import {
  deduped,
  type EventSubscriber,
  KafkaEventPublisher,
  KafkaEventSubscriber,
  type ProcessedEvents,
} from '@chronos/events';
import type { Logger } from '@chronos/logger';
import type { ReadinessRegistry, ServiceConfig } from '@chronos/service-kit';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { notificationsConfig } from './config.js';
import { type EventPublisher, OutboxRelay } from './events/outbox.js';
import { every } from './events/scheduler.js';
import { Notifier } from './notifier.js';
import { type PushSender, RecordingPushSender } from './push/sender.js';
import { PgProcessedEvents, PgSubscriptionStore } from './subscription-store.js';

export type NotificationsConfig = ServiceConfig<typeof notificationsConfig>;

export const RELAY_INTERVAL_MS = 1_000;

export interface RuntimeOverrides {
  publisher?: EventPublisher;
  subscriber?: EventSubscriber;
  sender?: PushSender;
  processed?: ProcessedEvents;
  now?: () => Date;
}

export interface NotificationsRuntime {
  store: PgSubscriptionStore;
  notifier: Notifier;
  close: () => Promise<void>;
}

export function createNotificationsRuntime(
  config: NotificationsConfig,
  readiness: ReadinessRegistry,
  logger: Logger,
  overrides: RuntimeOverrides = {},
): NotificationsRuntime {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL.reveal(), max: 10 });
  readiness.register('database', async () => {
    await pool.query('select 1');
  });
  const db = drizzle(pool);
  const store = new PgSubscriptionStore(db, overrides.now);
  const sender = overrides.sender ?? new RecordingPushSender();
  const notifier = new Notifier(store, sender, logger);
  const processed = overrides.processed ?? new PgProcessedEvents(db);

  const kafka =
    overrides.publisher === undefined && config.KAFKA_BROKERS
      ? new KafkaEventPublisher({
          brokers: config.KAFKA_BROKERS,
          clientId: 'notifications',
          logger,
        })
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
      ? new KafkaEventSubscriber({
          brokers: config.KAFKA_BROKERS,
          clientId: 'notifications',
          logger,
        })
      : undefined);
  if (subscriber) {
    subscriber.subscribe(
      'match.created',
      deduped(processed, async (event) => {
        for (const accountId of event.data.accountIds)
          await notifier.notify(accountId, 'new_match');
      }),
    );
    subscriber.subscribe('account.erasure_requested', async (event) => {
      const removed = await store.erase(event.data.accountId);
      logger.info({ removed }, 'push subscriptions erased');
    });
    subscriber.start().catch((err: unknown) => {
      logger.error({ err }, 'notification events not consumed');
    });
  } else {
    logger.warn('events not consumed: KAFKA_BROKERS is not set (ADR-0025)');
  }

  return {
    store,
    notifier,
    close: async () => {
      await subscriber?.close();
      await stopRelay();
      await kafka?.close();
      await pool.end();
    },
  };
}
