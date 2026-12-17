import { type EventSubscriber, KafkaEventPublisher, KafkaEventSubscriber } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import type { ReadinessRegistry, ServiceConfig } from '@chronos/service-kit';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { moderationConfig } from './config.js';
import { type EventPublisher, OutboxRelay } from './events/outbox.js';
import { every } from './events/scheduler.js';
import { ReportStore } from './reports/report-store.js';
import { ReviewStore } from './reports/review-store.js';

export type ModerationConfig = ServiceConfig<typeof moderationConfig>;

export const RELAY_INTERVAL_MS = 1_000;

export interface RuntimeOverrides {
  publisher?: EventPublisher;
  subscriber?: EventSubscriber;
  now?: () => Date;
}

export interface ModerationRuntime {
  store: ReportStore;
  review: ReviewStore;
  close: () => Promise<void>;
}

export function createModerationRuntime(
  config: ModerationConfig,
  readiness: ReadinessRegistry,
  logger: Logger,
  overrides: RuntimeOverrides = {},
): ModerationRuntime {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL.reveal(), max: 10 });
  readiness.register('database', async () => {
    await pool.query('select 1');
  });
  const db = drizzle(pool);
  const store = new ReportStore(db, overrides.now);
  const review = new ReviewStore(db, overrides.now);

  const kafka =
    overrides.publisher === undefined && config.KAFKA_BROKERS
      ? new KafkaEventPublisher({ brokers: config.KAFKA_BROKERS, clientId: 'moderation', logger })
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
      ? new KafkaEventSubscriber({ brokers: config.KAFKA_BROKERS, clientId: 'moderation', logger })
      : undefined);
  if (subscriber) {
    subscriber.subscribe('account.erasure_requested', async (event) => {
      const unlinked = await store.erase(event.data.accountId);
      logger.info({ accountId: event.data.accountId, unlinked }, 'reporter unlinked from reports');
    });
    subscriber.start().catch((err: unknown) => {
      logger.error({ err }, 'moderation events not consumed');
    });
  } else {
    logger.warn('erasure events not consumed: KAFKA_BROKERS is not set (ADR-0025)');
  }

  return {
    store,
    review,
    close: async () => {
      await subscriber?.close();
      await stopRelay();
      await kafka?.close();
      await pool.end();
    },
  };
}
