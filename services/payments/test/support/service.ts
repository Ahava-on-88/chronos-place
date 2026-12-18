import { createServer } from 'node:net';
import { InMemoryEventBus } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import type { Observable } from 'rxjs';
import { PAYMENTS_ALLOW_LIST } from '../../src/allow-list.js';
import { createAppModule } from '../../src/app.module.js';
import { paymentsConfig } from '../../src/config.js';
import { PAYMENTS_PACKAGE, PAYMENTS_PROTO } from '../../src/proto.js';

export interface PaymentsClient {
  getEntitlement: (request: {
    accountId: string;
  }) => Observable<{ tier: number; expiresAt?: unknown }>;
}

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
  const grpcPort = await freePort();
  const service: RunningService = await bootstrapService({
    module: createAppModule({ publisher: bus, subscriber: bus }),
    extraConfig: paymentsConfig,
    grpc: { packageName: PAYMENTS_PACKAGE, protoPath: PAYMENTS_PROTO },
    allowList: PAYMENTS_ALLOW_LIST,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'payments',
      HTTP_PORT: String(httpPort),
      GRPC_PORT: String(grpcPort),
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
  const proxy = ClientProxyFactory.create({
    transport: Transport.GRPC,
    options: {
      package: PAYMENTS_PACKAGE,
      protoPath: PAYMENTS_PROTO,
      url: `127.0.0.1:${String(grpcPort)}`,
    },
  }) as unknown as ClientGrpc & { close: () => void };
  return {
    client: proxy.getService<PaymentsClient>('PaymentsService'),
    bus,
    http,
    webhook: (body: unknown, authorization = `Bearer ${WEBHOOK_SECRET}`) =>
      fetch(`${http}/webhooks/revenuecat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization },
        body: JSON.stringify(body),
      }),
    stop: async () => {
      proxy.close();
      await service.shutdown('test');
    },
  };
}
