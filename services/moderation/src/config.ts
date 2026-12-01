import { hostList, postgresUrl } from '@chronos/config';

/** The moderation service's own settings, merged with the kit's. */
export const moderationConfig = {
  DATABASE_URL: postgresUrl,
  /**
   * Kafka brokers (ADR-0019): report.created and the erasure confirmation out through the outbox,
   * account.erasure_requested in. Unset: nothing is consumed and events wait in the outbox.
   */
  KAFKA_BROKERS: hostList.optional(),
};
