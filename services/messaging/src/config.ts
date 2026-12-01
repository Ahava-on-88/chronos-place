import { hostList, postgresUrl, redisUrl } from '@chronos/config';
import { z } from 'zod';

/** The messaging service's own settings, merged with the kit's. */
export const messagingConfig = {
  DATABASE_URL: postgresUrl,
  /**
   * Kafka brokers (ADR-0019): match.ended, block.created and account.erasure_requested in, the
   * erasure confirmation out through the outbox. Unset: nothing is consumed and confirmations wait.
   */
  KAFKA_BROKERS: hostList.optional(),
  /** host:port of matching, asked on every claim, send and list (ADR-0029 d). */
  MATCHING_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50056'),
  /**
   * Redis for the "messages waiting" nudge to the gateway (ADR-0029 g). Unset: no live nudges, and
   * apps only see new messages when they next fetch.
   */
  REDIS_URL: redisUrl.optional(),
};
