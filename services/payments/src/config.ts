import { hostList, postgresUrl, secret } from '@chronos/config';
import { z } from 'zod';

/** The payments service's own settings, merged with the kit's. */
export const paymentsConfig = {
  DATABASE_URL: postgresUrl,
  /** Kafka brokers (ADR-0019): entitlement.changed and the erasure confirmation out, erasure in. */
  KAFKA_BROKERS: hostList.optional(),
  /**
   * The value RevenueCat sends in the Authorization header of its webhooks, without "Bearer ".
   * Unset: the webhook answers 503 and nothing is recorded.
   */
  REVENUECAT_WEBHOOK_SECRET: secret(32).optional(),
  /** Events from the other RevenueCat environment are recorded and ignored. */
  REVENUECAT_ENVIRONMENT: z.enum(['SANDBOX', 'PRODUCTION']).default('SANDBOX'),
};
