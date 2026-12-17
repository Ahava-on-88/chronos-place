import { type EventSubscriber, KafkaEventPublisher, KafkaEventSubscriber } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import {
  grpcClientCredentials,
  type ReadinessRegistry,
  type ServiceConfig,
} from '@chronos/service-kit';
import { redisFromConfig } from '@chronos/redis';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { messagingConfig } from './config.js';
import { type EventPublisher, OutboxRelay } from './events/outbox.js';
import { every } from './events/scheduler.js';
import { MessagingStore } from './messaging/messaging-store.js';
import { MessagingService } from './messaging/messaging.service.js';
import { NO_NUDGES, type Nudges, RedisNudges } from './messaging/nudges.js';
import { MatchingRelationships, type Relationships } from './messaging/relationships.js';
import { Attachments } from './messaging/attachments.js';
import {
  createS3Client,
  InMemoryMediaStorage,
  type MediaStorage,
  S3MediaStorage,
} from './messaging/media-storage.js';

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
  media?: MediaStorage;
  now?: () => Date;
}

export interface MessagingRuntime {
  store: MessagingStore;
  service: MessagingService;
  attachments: Attachments;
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
      nudges = new RedisNudges(
        redisFromConfig(config.REDIS_URL.reveal(), config, {
          lazyConnect: false,
          maxRetriesPerRequest: 1,
        }),
        logger,
      );
    } else {
      logger.warn('chat nudges disabled: REDIS_URL is not set');
      nudges = NO_NUDGES;
    }
  }
  const service = new MessagingService({ store, relationships, nudges, logger });

  // ADR-0032: chat files. Development without a bucket keeps them in memory.
  let media = overrides.media;
  let closeMedia: () => void = () => undefined;
  if (media === undefined) {
    if (config.CHAT_MEDIA_BUCKET) {
      const credentials =
        config.S3_ACCESS_KEY_ID !== undefined && config.S3_SECRET_ACCESS_KEY !== undefined
          ? {
              accessKeyId: config.S3_ACCESS_KEY_ID,
              secretAccessKey: config.S3_SECRET_ACCESS_KEY.reveal(),
            }
          : undefined;
      const client = createS3Client({
        region: config.AWS_REGION,
        ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT } : {}),
        ...(credentials ? { credentials } : {}),
      });
      const publicClient = config.S3_PUBLIC_ENDPOINT
        ? createS3Client({
            region: config.AWS_REGION,
            endpoint: config.S3_PUBLIC_ENDPOINT,
            ...(credentials ? { credentials } : {}),
          })
        : undefined;
      media = new S3MediaStorage({
        client,
        ...(publicClient ? { publicClient } : {}),
        bucket: config.CHAT_MEDIA_BUCKET,
      });
      closeMedia = () => {
        client.destroy();
        publicClient?.destroy();
      };
    } else if (['local', 'test', 'development'].includes(config.NODE_ENV)) {
      logger.warn('chat files: kept in memory (development, no bucket configured)');
      media = new InMemoryMediaStorage();
    } else {
      throw new Error('CHAT_MEDIA_BUCKET is required outside development');
    }
  }
  const attachments = new Attachments({
    db,
    storage: media,
    relationships,
    logger,
    ...(overrides.now ? { now: overrides.now } : {}),
  });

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
      await attachments.expire();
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
      await attachments.deleteMatch(event.data.matchId);
      const deleted = await store.deleteMatch(event.data.matchId);
      if (deleted > 0) logger.info({ deleted }, 'envelopes deleted: match ended');
    });
    subscriber.subscribe('block.created', async (event) => {
      await attachments.deletePair(event.data.blockerId, event.data.blockedId);
      const deleted = await store.deletePair(event.data.blockerId, event.data.blockedId);
      if (deleted > 0) logger.info({ deleted }, 'envelopes deleted: block');
    });
    subscriber.subscribe('account.erasure_requested', async (event) => {
      // Files first: the confirmation in store.erase must only go out once they're gone.
      await attachments.erase(event.data.accountId);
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
    attachments,
    close: async () => {
      closeMedia();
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
