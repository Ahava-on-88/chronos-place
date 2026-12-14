import { createServer } from 'node:net';
import { InMemoryEventBus } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import type { Observable } from 'rxjs';
import { MESSAGING_ALLOW_LIST } from '../../src/allow-list.js';
import { createAppModule } from '../../src/app.module.js';
import { messagingConfig } from '../../src/config.js';
import type { Nudges } from '../../src/messaging/nudges.js';
import { InMemoryMediaStorage } from '../../src/messaging/media-storage.js';
import { MatchingUnavailable, type Relationships } from '../../src/messaging/relationships.js';
import { MESSAGING_PACKAGE, MESSAGING_PROTO } from '../../src/proto.js';

type Call<Req, Res> = (request: Req) => Observable<Res>;

export interface WireKey {
  keyId: string;
  publicKey: string;
  signature: string;
}
export interface WireEnvelope {
  envelopeId: string;
  matchId: string;
  senderDeviceId: string;
  kind: number;
  ciphertext: Buffer;
  sentAt: unknown;
}

export interface MessagingClient {
  publishKeys: Call<
    {
      accountId: string;
      identityKey: string;
      signingKey: string;
      fallbackKey?: WireKey;
      oneTimeKeys?: WireKey[];
    },
    { deviceId: string; oneTimeKeyCount: number; deviceReplaced: boolean }
  >;
  claimKeyBundle: Call<
    { accountId: string; otherAccountId: string },
    {
      deviceId: string;
      identityKey: string;
      signingKey: string;
      oneTimeKey?: WireKey | null;
      fallbackKey?: WireKey | null;
    }
  >;
  sendEnvelope: Call<
    {
      senderAccountId: string;
      senderDeviceId: string;
      recipientAccountId: string;
      recipientDeviceId: string;
      kind: number;
      ciphertext: Buffer;
      clientMessageId: string;
    },
    { envelopeId: string; sentAt: unknown }
  >;
  listEnvelopes: Call<
    { accountId: string; deviceId: string; pageSize?: number; pageToken?: string },
    { envelopes?: WireEnvelope[]; nextPageToken: string }
  >;
  ackEnvelopes: Call<
    { accountId: string; deviceId: string; envelopeIds: string[] },
    { deleted: number }
  >;
  createAttachmentUpload: Call<
    { accountId: string; otherAccountId: string; kind: number; byteLength: number },
    { attachmentId: string; uploadUrl: string; expiresAt: unknown }
  >;
  getAttachmentLink: Call<
    { accountId: string; attachmentId: string },
    { downloadUrl: string; expiresAt: unknown }
  >;
}

/**
 * Matching stand-in: pairs are matched with `match(a, b, id)`, blocked with `block(a, b)`, and
 * `down = true` makes every answer fail as if matching were unreachable.
 */
export class FakeRelationships implements Relationships {
  readonly #matches = new Map<string, string>();
  readonly #blocks = new Set<string>();
  down = false;
  calls = 0;

  static key = (a: string, b: string) => [a, b].sort().join(':');

  match(a: string, b: string, matchId: string): void {
    this.#matches.set(FakeRelationships.key(a, b), matchId);
  }
  unmatch(a: string, b: string): void {
    this.#matches.delete(FakeRelationships.key(a, b));
  }
  block(a: string, b: string): void {
    this.#blocks.add(FakeRelationships.key(a, b));
    this.unmatch(a, b);
  }

  activeMatch(a: string, b: string): Promise<string | undefined> {
    this.calls += 1;
    if (this.down) return Promise.reject(new MatchingUnavailable());
    const key = FakeRelationships.key(a, b);
    return Promise.resolve(this.#blocks.has(key) ? undefined : this.#matches.get(key));
  }
}

/** Records the nudges sent, which carry the recipient only. */
export class RecordingNudges implements Nudges {
  readonly sent: string[] = [];
  waiting(accountId: string): Promise<void> {
    this.sent.push(accountId);
    return Promise.resolve();
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('no port'));
      });
    });
  });

/** The real service over gRPC (allow-list off without TLS in tests), with fakes for its peers. */
export async function startService(
  databaseUrl: string,
  options: { now?: () => Date; logger?: Logger } = {},
) {
  const bus = new InMemoryEventBus();
  const relationships = new FakeRelationships();
  const nudges = new RecordingNudges();
  const media = new InMemoryMediaStorage();
  const grpcPort = await freePort();
  const service: RunningService = await bootstrapService({
    module: createAppModule({
      publisher: bus,
      subscriber: bus,
      relationships,
      nudges,
      media,
      ...(options.now ? { now: options.now } : {}),
    }),
    extraConfig: messagingConfig,
    grpc: { packageName: MESSAGING_PACKAGE, protoPath: MESSAGING_PROTO },
    allowList: MESSAGING_ALLOW_LIST,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'messaging',
      HTTP_PORT: String(await freePort()),
      GRPC_PORT: String(grpcPort),
      SHUTDOWN_DRAIN_MS: '0',
      DATABASE_URL: databaseUrl,
    },
    onInvalidConfig: 'throw',
    installSignalHandlers: false,
    exit: () => undefined,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const proxy = ClientProxyFactory.create({
    transport: Transport.GRPC,
    options: {
      package: MESSAGING_PACKAGE,
      protoPath: MESSAGING_PROTO,
      url: `127.0.0.1:${String(grpcPort)}`,
    },
  }) as unknown as ClientGrpc & { close: () => void };
  return {
    client: proxy.getService<MessagingClient>('MessagingService'),
    bus,
    relationships,
    nudges,
    media,
    stop: async () => {
      proxy.close();
      await service.shutdown('test');
    },
  };
}

export async function grpcError(
  promise: Promise<unknown>,
): Promise<{ code?: number; details?: string } | undefined> {
  return (await promise.then(
    () => undefined,
    (e: unknown) => e,
  )) as { code?: number; details?: string } | undefined;
}
