import { type EventSubscriber, KafkaEventPublisher, KafkaEventSubscriber } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import {
  grpcClientCredentials,
  type ReadinessRegistry,
  type ServiceConfig,
} from '@chronos/service-kit';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { messagingConfig } from './config.js';
import { type EventPublisher, OutboxRelay } from './events/outbox.js';
import { every } from './events/scheduler.js';
import { MessagingStore } from './messaging/messaging-store.js';
import { MessagingService } from './messaging/messaging.service.js';
import { NO_NUDGES, type Nudges, RedisNudges } from './messaging/nudges.js';
import { MatchingRelationships, type Relationships } from './messaging/relationships.js';

export type MessagingConfig = ServiceConfig<typeof messagingConfig>;

/** How often the outbox relay sends waiting events. */
export const RELAY_INTERVAL_MS = 1_000;
/** How often expired envelopes are deleted (ADR-0029 e). */
export const EXPIRY_INTERVAL_MS = 60 * 60 * 1_000;

export interface RuntimeOverrides {
  publisher?: EventPublisher;
  subscriber?: EventSubscriber;
  relationships?: Relationships;
  nudges?: Nudges;
  now?: () => Date;
}

export interface MessagingRuntime {
  store: MessagingStore;
  service: MessagingService;
  close: () => Promise<void>;
}

export function createMessagingRuntime(
  config: MessagingConfig,
  readiness: ReadinessRegistry,
  logger: Logger,
  overrides: RuntimeOverrides = {},
): MessagingRuntime {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL.reveal(), max: 10 });
  readiness.register('database', async () => {
    await pool.query('select 1');
  });
  const db = drizzle(pool);
  const store = new MessagingStore(db, overrides.now);
  const relationships =
    overrides.relationships ??
    new MatchingRelationships(
      config.MATCHING_GRPC_ADDRESS,
      grpcClientCredentials(config, 'matching'),
    );
  let nudges = overrides.nudges;
  if (nudges === undefined) {
    if (config.REDIS_URL) {
      nudges = new RedisNudges(config.REDIS_URL.reveal(), logger);
    } else {
      logger.warn('chat nudges disabled: REDIS_URL is not set');
      nudges = NO_NUDGES;
    }
  }
  const service = new MessagingService({ store, relationships, nudges, logger });

  const kafka =
    overrides.publisher === undefined && config.KAFKA_BROKERS
      ? new KafkaEventPublisher({ brokers: config.KAFKA_BROKERS, clientId: 'messaging', logger })
      : undefined;
  const publisher = overrides.publisher ?? kafka;
  let stopRelay: () => Promise<void> = () => Promise.resolve();
  if (publisher) {
    const relay = new OutboxRelay({ db, publisher, logger });
    stopRelay = every('outbox-relay', RELAY_INTERVAL_MS, () => relay.runOnce(), logger);
  } else {
    logger.warn('outbox relay disabled: KAFKA_BROKERS is not set');
  }

  const stopExpiry = every(
    'envelope-expiry',
    EXPIRY_INTERVAL_MS,
    async () => {
      let total = 0;
      for (let n = await store.expire(); n > 0; n = await store.expire()) total += n;
      if (total > 0) logger.info({ deleted: total }, 'expired envelopes deleted');
    },
    logger,
  );

  // ADR-0029 f: deletions on unmatch, block and erasure. Counts only in logs, never ids of pairs.
  const subscriber =
    overrides.subscriber ??
    (config.KAFKA_BROKERS
      ? new KafkaEventSubscriber({ brokers: config.KAFKA_BROKERS, clientId: 'messaging', logger })
      : undefined);
  if (subscriber) {
    subscriber.subscribe('match.ended', async (event) => {
      const deleted = await store.deleteMatch(event.data.matchId);
      if (deleted > 0) logger.info({ deleted }, 'envelopes deleted: match ended');
    });
    subscriber.subscribe('block.created', async (event) => {
      const deleted = await store.deletePair(event.data.blockerId, event.data.blockedId);
      if (deleted > 0) logger.info({ deleted }, 'envelopes deleted: block');
    });
    subscriber.subscribe('account.erasure_requested', async (event) => {
      const counts = await store.erase(event.data.accountId);
      logger.info({ accountId: event.data.accountId, ...counts }, 'messaging data erased');
    });
    subscriber.start().catch((err: unknown) => {
      logger.error({ err }, 'messaging events not consumed');
    });
  } else {
    logger.warn('messaging events not consumed: KAFKA_BROKERS is not set (ADR-0025, ADR-0029)');
  }

  return {
    store,
    service,
    close: async () => {
      await subscriber?.close();
      await stopRelay();
      await stopExpiry();
      await kafka?.close();
      await nudges.close?.();
      relationships.close?.();
      await pool.end();
    },
  };
}
