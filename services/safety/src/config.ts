import { hostList, httpUrl, postgresUrl } from '@chronos/config';
import { z } from 'zod';

/** The safety service's own settings, merged with the kit's. */
export const safetyConfig = {
  DATABASE_URL: postgresUrl,
  /** Kafka brokers (ADR-0019): erasure in, the erasure confirmation out. */
  KAFKA_BROKERS: hostList.optional(),
  /**
   * Where emails to trusted contacts go. "mailpit" delivers to the local test inbox and is allowed
   * only in development environments; "recording" keeps them in memory (tests). A real provider is
   * added with its own ADR once one is chosen.
   */
  EMAIL_PROVIDER: z.enum(['mailpit', 'recording']).default('mailpit'),
  MAILPIT_URL: httpUrl.default('http://127.0.0.1:8025'),
  /** The member web app, for the link a contact opens to agree. */
  WEB_BASE_URL: httpUrl.default('http://localhost:3000'),
  /** Times in emails are shown in this zone. The launch market is South Africa. */
  EMAIL_TIME_ZONE: z
    .string()
    .default('Africa/Johannesburg')
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en-ZA', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, 'must be an IANA time zone'),
};

/** Environments where development stand-ins (Mailpit) are allowed. */
export const DEVELOPMENT_ENVIRONMENTS = ['local', 'test', 'development'] as const;
