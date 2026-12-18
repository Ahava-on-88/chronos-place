import { type EventSubscriber, KafkaEventPublisher, KafkaEventSubscriber } from '@chronos/events';
import type { Logger } from '@chronos/logger';
import type { ReadinessRegistry, ServiceConfig } from '@chronos/service-kit';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { DEVELOPMENT_ENVIRONMENTS, type safetyConfig } from './config.js';
import { ContactStore } from './contact-store.js';
import { type EmailSender, MailpitEmailSender, RecordingEmailSender } from './email/sender.js';
import { type EventPublisher, OutboxRelay } from './events/outbox.js';
import { every } from './events/scheduler.js';

export type SafetyConfig = ServiceConfig<typeof safetyConfig>;

export const SAFETY_RUNTIME = Symbol('SAFETY_RUNTIME');
export const RELAY_INTERVAL_MS = 1_000;

/** Thrown at start-up for a configuration that is valid in shape but not allowed here. */
export class SafetyConfigError extends Error {}

export interface RuntimeOverrides {
  publisher?: EventPublisher;
  subscriber?: EventSubscriber;
  email?: EmailSender;
  now?: () => Date;
}

export interface SafetyRuntime {
  contacts: ContactStore;
  email: EmailSender;
  webBaseUrl: string;
  close: () => Promise<void>;
}

function emailSender(config: SafetyConfig, overrides: RuntimeOverrides): EmailSender {
  if (overrides.email) return overrides.email;
  if (!(DEVELOPMENT_ENVIRONMENTS as readonly string[]).includes(config.NODE_ENV)) {
    // The test inbox would swallow real alerts. A real provider is added with its own ADR.
    throw new SafetyConfigError('no email provider is configured for this environment');
  }
  return config.EMAIL_PROVIDER === 'recording'
    ? new RecordingEmailSender()
    : new MailpitEmailSender({ baseUrl: config.MAILPIT_URL });
}

export function createSafetyRuntime(
  config: SafetyConfig,
  readiness: ReadinessRegistry,
  logger: Logger,
  overrides: RuntimeOverrides = {},
): SafetyRuntime {
  const email = emailSender(config, overrides);
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL.reveal(), max: 10 });
  readiness.register('database', async () => {
    await pool.query('select 1');
  });
  const db = drizzle(pool);
  const contacts = new ContactStore(db, overrides.now);

  const kafka =
    overrides.publisher === undefined && config.KAFKA_BROKERS
      ? new KafkaEventPublisher({ brokers: config.KAFKA_BROKERS, clientId: 'safety', logger })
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
      ? new KafkaEventSubscriber({ brokers: config.KAFKA_BROKERS, clientId: 'safety', logger })
      : undefined);
  if (subscriber) {
    subscriber.subscribe('account.erasure_requested', async (event) => {
      await contacts.erase(event.data.accountId);
      logger.info('safety data erased');
    });
    subscriber.start().catch((err: unknown) => {
      logger.error({ err }, 'safety events not consumed');
    });
  } else {
    logger.warn('erasure events not consumed: KAFKA_BROKERS is not set (ADR-0025)');
  }

  return {
    contacts,
    email,
    webBaseUrl: config.WEB_BASE_URL,
    close: async () => {
      await subscriber?.close();
      await stopRelay();
      await kafka?.close();
      await pool.end();
    },
  };
}
