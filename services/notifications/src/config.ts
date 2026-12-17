import { hostList, postgresUrl } from '@chronos/config';
import { z } from 'zod';

/** The notifications service's own settings, merged with the kit's. */
export const notificationsConfig = {
  DATABASE_URL: postgresUrl,
  /**
   * Kafka brokers (ADR-0019): match.created and account.erasure_requested in, the erasure
   * confirmation out through the outbox. Unset: nothing is consumed.
   */
  KAFKA_BROKERS: hostList.optional(),
  /**
   * Where pushes go. "recording" keeps them in memory and sends nothing: development and tests only.
   * A real web-push provider (VAPID keys) is added with its own ADR (TASKS M6.1).
   */
  PUSH_PROVIDER: z.enum(['recording']).default('recording'),
};
