import { createServer } from 'node:net';
import { InMemoryEventBus } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { createAppModule } from '../../src/app.module.js';
import { notificationsConfig } from '../../src/config.js';
import { RecordingPushSender } from '../../src/push/sender.js';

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

/** The service with an in-memory event bus and a recording push sender. */
export async function startService(databaseUrl: string, options: { logger?: Logger } = {}) {
  const bus = new InMemoryEventBus();
  const sender = new RecordingPushSender();
  const httpPort = await freePort();
  const service: RunningService = await bootstrapService({
    module: createAppModule({ publisher: bus, subscriber: bus, sender }),
    extraConfig: notificationsConfig,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'notifications',
      HTTP_PORT: String(httpPort),
      GRPC_PORT: String(await freePort()),
      SHUTDOWN_DRAIN_MS: '0',
      DATABASE_URL: databaseUrl,
    },
    onInvalidConfig: 'throw',
    installSignalHandlers: false,
    exit: () => undefined,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  return {
    bus,
    sender,
    http: `http://127.0.0.1:${String(httpPort)}`,
    stop: () => service.shutdown('test'),
  };
}
