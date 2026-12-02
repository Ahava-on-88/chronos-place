import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Logger } from '@chronos/logger';
import {
  buildSchema,
  type ExecutionArgs,
  GraphQLError,
  type GraphQLSchema,
  Kind,
  OperationTypeNode,
  parse,
  validate,
} from 'graphql';
import { CloseCode } from 'graphql-ws';
import { useServer } from 'graphql-ws/use/ws';
import { WebSocketServer } from 'ws';
import { buildContext, type Viewer } from '../auth/context.js';
import type { AccountInfo } from '../auth/guard.js';
import { ACCESS_COOKIE, type CookieOptions, parseCookies } from '../auth/cookies.js';
import type { SigningKeyCache } from '../auth/signing-keys.js';
import type { PersistedOperations } from '../limits/persisted-operations.js';
import type { NudgeHub } from './nudge-hub.js';

/** Where the chat WebSocket listens, beside /graphql (ADR-0029 g). */
export const CHAT_SOCKET_PATH = '/graphql/ws';
/** Open sockets one member may hold on one replica (several tabs, a reconnect in flight). */
export const MAX_SOCKETS_PER_ACCOUNT = 5;
/** Clients only send small control messages. */
const MAX_MESSAGE_BYTES = 16 * 1024;

export interface ChatSocketOptions {
  sdl: string;
  hub: NudgeHub;
  keys: SigningKeyCache;
  accountInfo: (accountId: string) => Promise<AccountInfo>;
  /** Pages allowed to open the socket. Undefined only in development: any localhost origin. */
  origins: readonly string[] | undefined;
  cookieOptions: CookieOptions;
  trustedHops: number;
  persistedOperations: PersistedOperations | undefined;
  enforcePersistedOperations: boolean;
  logger: Logger;
}

interface Session {
  viewer: Viewer;
  /** Seconds since the epoch at which the access token expires; the socket closes then. */
  expiresAt: number;
}

const refuseUpgrade = (socket: Duplex, statusLine: string): void => {
  socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

const allowedOrigin = (origin: string | undefined, origins: readonly string[] | undefined) => {
  if (origin === undefined) return false;
  if (origins !== undefined) return origins.includes(origin);
  try {
    const { hostname, protocol } = new URL(origin);
    return (
      (protocol === 'http:' || protocol === 'https:') &&
      (hostname === 'localhost' || hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
};

const expiryOf = (token: string | undefined): number => {
  try {
    const payload = JSON.parse(Buffer.from(token?.split('.')[1] ?? '', 'base64url').toString()) as {
      exp?: unknown;
    };
    return typeof payload.exp === 'number' ? payload.exp : 0;
  } catch {
    return 0;
  }
};

const mayChat = (info: AccountInfo) => info.state === 'active' && info.verified;

/**
 * One coalescing queue per subscription: any number of nudges between reads become one
 * `chatWaiting: true`, so a burst of messages never piles up on the socket.
 */
function waitingStream(
  listen: (wake: () => void) => () => void,
  stillAllowed: () => Promise<boolean>,
): AsyncGenerator<{ chatWaiting: true }> {
  // Changed by the listener and by return(), which the type checker can't see from inside the loop.
  const state = { pending: false, done: false };
  let wake: (() => void) | undefined;
  const stop = listen(() => {
    state.pending = true;
    wake?.();
  });
  const finish = () => {
    state.done = true;
    stop();
    wake?.();
  };
  const generator = (async function* () {
    try {
      while (!state.done) {
        if (!state.pending) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        state.pending = false;
        if (!(await stillAllowed())) return;
        yield { chatWaiting: true as const };
      }
    } finally {
      finish();
    }
  })();
  const originalReturn = generator.return.bind(generator);
  generator.return = (value) => {
    finish();
    return originalReturn(value);
  };
  return generator;
}

/** The only operation the socket runs: `subscription { chatWaiting }`, with aliases allowed. */
function onlyChatWaiting(args: ExecutionArgs): boolean {
  const operations = args.document.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
  const [operation] = operations;
  if (operations.length !== 1 || operation?.operation !== OperationTypeNode.SUBSCRIPTION)
    return false;
  if (args.document.definitions.length !== 1) return false;
  return operation.selectionSet.selections.every(
    (s) =>
      s.kind === Kind.FIELD && (s.name.value === 'chatWaiting' || s.name.value === '__typename'),
  );
}

/**
 * The chat WebSocket (graphql-ws protocol). A socket opens only from an allowed Origin, with a valid
 * session cookie, for an active account that has passed the selfie check; it closes when the access
 * token expires (the app reconnects after refreshing) and whenever a nudge finds the account no
 * longer allowed. It carries `chatWaiting: true` and nothing else.
 */
export function attachChatSocket(server: Server, options: ChatSocketOptions): () => Promise<void> {
  const schema: GraphQLSchema = buildSchema(options.sdl);
  const sessions = new WeakMap<IncomingMessage, Session>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  /** Open sockets per member on this replica. */
  const open = new Map<string, number>();

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (request.url ?? '').split('?')[0];
    if (path !== CHAT_SOCKET_PATH) return; // not ours: leave it for anyone else, or time out
    void (async () => {
      const origin = request.headers.origin;
      if (!allowedOrigin(typeof origin === 'string' ? origin : undefined, options.origins)) {
        refuseUpgrade(socket, '403 Forbidden');
        return;
      }
      const like = {
        headers: request.headers,
        ...(request.socket.remoteAddress
          ? { socket: { remoteAddress: request.socket.remoteAddress } }
          : {}),
      };
      const ctx = await buildContext(like, {
        keys: options.keys,
        cookieOptions: options.cookieOptions,
        trustedHops: options.trustedHops,
      });
      if (!ctx.viewer) {
        refuseUpgrade(socket, '401 Unauthorized');
        return;
      }
      const viewer = ctx.viewer;
      if (!mayChat(await options.accountInfo(viewer.accountId))) {
        refuseUpgrade(socket, '403 Forbidden');
        return;
      }
      if ((open.get(viewer.accountId) ?? 0) >= MAX_SOCKETS_PER_ACCOUNT) {
        refuseUpgrade(socket, '429 Too Many Requests');
        return;
      }
      const access = parseCookies(request.headers.cookie).get(ACCESS_COOKIE);
      sessions.set(request, { viewer, expiresAt: expiryOf(access) });
      wss.handleUpgrade(request, socket, head, (ws) => {
        const id = viewer.accountId;
        open.set(id, (open.get(id) ?? 0) + 1);
        ws.once('close', () => {
          const left = (open.get(id) ?? 1) - 1;
          if (left > 0) open.set(id, left);
          else open.delete(id);
        });
        wss.emit('connection', ws, request);
      });
    })().catch((err: unknown) => {
      options.logger.warn({ err }, 'chat socket upgrade failed');
      refuseUpgrade(socket, '503 Service Unavailable');
    });
  };
  server.on('upgrade', onUpgrade);

  const disposable = useServer(
    {
      schema,
      onConnect: (ctx) => {
        const session = sessions.get(ctx.extra.request);
        if (!session) return false;
        const ms = session.expiresAt * 1000 - Date.now();
        if (ms <= 0) return false;
        const timer = setTimeout(() => {
          ctx.extra.socket.close(CloseCode.Unauthorized, 'Session expired');
        }, ms);
        ctx.extra.socket.once('close', () => {
          clearTimeout(timer);
        });
        return true;
      },
      onSubscribe: (ctx, _id, payload) => {
        const session = sessions.get(ctx.extra.request);
        if (!session) return [new GraphQLError('Sign in to continue.')];
        let query = payload.query;
        const hash = (
          payload.extensions?.['persistedQuery'] as { sha256Hash?: unknown } | undefined
        )?.sha256Hash;
        if (typeof hash === 'string') query = options.persistedOperations?.get(hash) ?? '';
        else if (options.enforcePersistedOperations) query = '';
        if (!query) return [new GraphQLError('Only approved operations are accepted.')];
        let document;
        try {
          document = parse(query);
        } catch {
          return [new GraphQLError('Invalid request.')];
        }
        if (validate(schema, document).length > 0) return [new GraphQLError('Invalid request.')];
        const { accountId } = session.viewer;
        const args: ExecutionArgs = {
          schema,
          document,
          rootValue: {
            chatWaiting: () =>
              waitingStream(
                (wake) => options.hub.listen(accountId, wake),
                async () => {
                  if (mayChat(await options.accountInfo(accountId))) return true;
                  ctx.extra.socket.close(CloseCode.Forbidden, 'Forbidden');
                  return false;
                },
              ),
          },
          contextValue: {},
        };
        if (!onlyChatWaiting(args)) return [new GraphQLError('Operation not allowed.')];
        return args;
      },
    },
    wss,
  );

  return async () => {
    server.off('upgrade', onUpgrade);
    for (const client of wss.clients) client.terminate();
    await disposable.dispose();
  };
}
