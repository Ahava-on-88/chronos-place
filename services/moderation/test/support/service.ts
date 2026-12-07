import { createServer } from 'node:net';
import { InMemoryEventBus } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import type { Observable } from 'rxjs';
import { MODERATION_ALLOW_LIST } from '../../src/allow-list.js';
import { createAppModule } from '../../src/app.module.js';
import { moderationConfig } from '../../src/config.js';
import { MODERATION_PACKAGE, MODERATION_PROTO } from '../../src/proto.js';

export interface ModerationClient {
  submitReport: (request: {
    reportId: string;
    reporterAccountId: string;
    subjectAccountId: string;
    matchId?: string;
    category: number;
    evidence?: { keyId: string; ciphertext: Buffer };
  }) => Observable<{ reportId: string; status: number; createdAt: unknown }>;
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

export async function startService(databaseUrl: string, options: { logger?: Logger } = {}) {
  const bus = new InMemoryEventBus();
  const grpcPort = await freePort();
  const service: RunningService = await bootstrapService({
    module: createAppModule({ publisher: bus, subscriber: bus }),
    extraConfig: moderationConfig,
    grpc: { packageName: MODERATION_PACKAGE, protoPath: MODERATION_PROTO },
    allowList: MODERATION_ALLOW_LIST,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'moderation',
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
      package: MODERATION_PACKAGE,
      protoPath: MODERATION_PROTO,
      url: `127.0.0.1:${String(grpcPort)}`,
    },
  }) as unknown as ClientGrpc & { close: () => void };
  return {
    client: proxy.getService<ModerationClient>('ModerationService'),
    bus,
    stop: async () => {
      proxy.close();
      await service.shutdown('test');
    },
  };
}
