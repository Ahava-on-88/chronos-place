import { createServer } from 'node:net';
import { InMemoryEventBus } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { createAppModule } from '../../src/app.module.js';
import { paymentsConfig } from '../../src/config.js';

export const WEBHOOK_SECRET = 'test-webhook-secret-0123456789abcdef';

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

/** The service with an in-memory event bus and a webhook secret. */
export async function startService(databaseUrl: string, options: { logger?: Logger } = {}) {
  const bus = new InMemoryEventBus();
  const httpPort = await freePort();
  const service: RunningService = await bootstrapService({
    module: createAppModule({ publisher: bus, subscriber: bus }),
    extraConfig: paymentsConfig,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'payments',
      HTTP_PORT: String(httpPort),
      GRPC_PORT: String(await freePort()),
      SHUTDOWN_DRAIN_MS: '0',
      DATABASE_URL: databaseUrl,
      REVENUECAT_WEBHOOK_SECRET: WEBHOOK_SECRET,
    },
    onInvalidConfig: 'throw',
    installSignalHandlers: false,
    exit: () => undefined,
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const http = `http://127.0.0.1:${String(httpPort)}`;
  return {
    bus,
    http,
    webhook: (body: unknown, authorization = `Bearer ${WEBHOOK_SECRET}`) =>
      fetch(`${http}/webhooks/revenuecat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization },
        body: JSON.stringify(body),
      }),
    stop: () => service.shutdown('test'),
  };
}
