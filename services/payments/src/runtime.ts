import { type EventSubscriber, KafkaEventPublisher, KafkaEventSubscriber } from '@chronos/events';
import type { Secret } from '@chronos/config';
import type { Logger } from '@chronos/logger';
import type { ReadinessRegistry, ServiceConfig } from '@chronos/service-kit';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { paymentsConfig } from './config.js';
import { EntitlementStore } from './entitlement-store.js';
import { type EventPublisher, OutboxRelay } from './events/outbox.js';
import { every } from './events/scheduler.js';

export type PaymentsConfig = ServiceConfig<typeof paymentsConfig>;

export const RELAY_INTERVAL_MS = 1_000;

export interface RuntimeOverrides {
  publisher?: EventPublisher;
  subscriber?: EventSubscriber;
  now?: () => Date;
}

export interface PaymentsRuntime {
  store: EntitlementStore;
  webhookSecret: Secret | undefined;
  environment: PaymentsConfig['REVENUECAT_ENVIRONMENT'];
  close: () => Promise<void>;
}

export function createPaymentsRuntime(
  config: PaymentsConfig,
  readiness: ReadinessRegistry,
  logger: Logger,
  overrides: RuntimeOverrides = {},
): PaymentsRuntime {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL.reveal(), max: 10 });
  readiness.register('database', async () => {
    await pool.query('select 1');
  });
  const db = drizzle(pool);
  const store = new EntitlementStore(db, overrides.now);

  const kafka =
    overrides.publisher === undefined && config.KAFKA_BROKERS
      ? new KafkaEventPublisher({ brokers: config.KAFKA_BROKERS, clientId: 'payments', logger })
      : undefined;
  const publisher = overrides.publisher ?? kafka;
  let stopRelay: () => Promise<void> = () => Promise.resolve();
  if (publisher) {
    const relay = new OutboxRelay({ db, publisher, logger });
    stopRelay = every('outbox-relay', RELAY_INTERVAL_MS, () => relay.runOnce(), logger);
  } else {
    logger.warn('outbox relay disabled: KAFKA_BROKERS is not set');
  }

  const subscriber =
    overrides.subscriber ??
    (config.KAFKA_BROKERS
      ? new KafkaEventSubscriber({ brokers: config.KAFKA_BROKERS, clientId: 'payments', logger })
      : undefined);
  if (subscriber) {
    subscriber.subscribe('account.erasure_requested', async (event) => {
      await store.erase(event.data.accountId);
      logger.info('entitlements erased');
    });
    subscriber.start().catch((err: unknown) => {
      logger.error({ err }, 'payments events not consumed');
    });
  } else {
    logger.warn('erasure events not consumed: KAFKA_BROKERS is not set (ADR-0025)');
  }
  if (!config.REVENUECAT_WEBHOOK_SECRET) {
    logger.warn('revenuecat webhook disabled: REVENUECAT_WEBHOOK_SECRET is not set');
  }

  return {
    store,
    webhookSecret: config.REVENUECAT_WEBHOOK_SECRET,
    environment: config.REVENUECAT_ENVIRONMENT,
    close: async () => {
      await subscriber?.close();
      await stopRelay();
      await kafka?.close();
      await pool.end();
    },
  };
}
