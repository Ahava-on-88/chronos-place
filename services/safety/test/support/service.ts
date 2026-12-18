import { createServer } from 'node:net';
import { InMemoryEventBus } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import type { Observable } from 'rxjs';
import { SAFETY_ALLOW_LIST } from '../../src/allow-list.js';
import { createAppModule } from '../../src/app.module.js';
import { safetyConfig } from '../../src/config.js';
import { RecordingEmailSender } from '../../src/email/sender.js';
import { SAFETY_PACKAGE, SAFETY_PROTO } from '../../src/proto.js';
import { SAFETY_RUNTIME, type SafetyRuntime } from '../../src/runtime.js';

interface Contact {
  name: string;
  emailHint: string;
  confirmedAt?: unknown;
}

/** google.protobuf.Timestamp on the wire, as the gateway will send it. */
export interface WireTimestamp {
  seconds: string;
  nanos: number;
}

export const wire = (at: Date): WireTimestamp => ({
  seconds: String(Math.floor(at.getTime() / 1000)),
  nanos: (at.getTime() % 1000) * 1_000_000,
});

interface CheckIn {
  id: string;
  dueAt: unknown;
  details?: string;
  alertedAt?: unknown;
}

export interface SafetyClient {
  getSafety: (request: {
    accountId: string;
  }) => Observable<{ contact?: Contact; checkIn?: CheckIn }>;
  setTrustedContact: (request: {
    accountId: string;
    contactName: string;
    contactEmail: string;
    memberName: string;
  }) => Observable<{ contact: Contact }>;
  confirmTrustedContact: (request: { token: string }) => Observable<{ memberName: string }>;
  removeTrustedContact: (request: { accountId: string }) => Observable<object>;
  startCheckIn: (request: {
    accountId: string;
    dueAt: WireTimestamp;
    details?: string;
    shareNow?: boolean;
  }) => Observable<{ checkIn: CheckIn }>;
  checkInSafe: (request: { accountId: string }) => Observable<object>;
  cancelCheckIn: (request: { accountId: string }) => Observable<object>;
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

/** The service with an in-memory event bus and a recording email sender. */
export async function startService(
  databaseUrl: string,
  options: { logger?: Logger; now?: () => Date } = {},
) {
  const bus = new InMemoryEventBus();
  const email = new RecordingEmailSender();
  const httpPort = await freePort();
  const grpcPort = await freePort();
  const service: RunningService = await bootstrapService({
    module: createAppModule({
      publisher: bus,
      subscriber: bus,
      email,
      ...(options.now ? { now: options.now } : {}),
    }),
    extraConfig: safetyConfig,
    grpc: { packageName: SAFETY_PACKAGE, protoPath: SAFETY_PROTO },
    allowList: SAFETY_ALLOW_LIST,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'safety',
      HTTP_PORT: String(httpPort),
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
      package: SAFETY_PACKAGE,
      protoPath: SAFETY_PROTO,
      url: `127.0.0.1:${String(grpcPort)}`,
    },
  }) as unknown as ClientGrpc & { close: () => void };
  return {
    client: proxy.getService<SafetyClient>('SafetyService'),
    bus,
    email,
    /** The token from the link in the newest email. */
    /** Runs the missed check-in sweep now, instead of waiting for the schedule. */
    alertDue: () => service.app.get<SafetyRuntime>(SAFETY_RUNTIME).alertDue(),
    lastToken: () => /#([A-Za-z0-9_-]{43})$/m.exec(email.sent.at(-1)?.text ?? '')?.[1] ?? '',
    stop: async () => {
      proxy.close();
      await service.shutdown('test');
    },
  };
}
