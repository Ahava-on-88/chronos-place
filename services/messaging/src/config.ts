import { hostList, httpUrl, postgresUrl, redisUrl, secret } from '@chronos/config';
import { z } from 'zod';
import { redisIamConfig } from '@chronos/redis';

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
  /** IAM sign-in to ElastiCache (ADR-0033). Unset locally. */
  ...redisIamConfig,
  /**
   * The private bucket for encrypted chat photos and voice notes (ADR-0032). Unset in development
   * keeps them in memory; required elsewhere.
   */
  CHAT_MEDIA_BUCKET: z.string().min(3).optional(),
  /** SeaweedFS locally (http://127.0.0.1:8333); unset in AWS. */
  S3_ENDPOINT: httpUrl.optional(),
  /** Where browsers reach storage, when it differs from S3_ENDPOINT (signs the links). */
  S3_PUBLIC_ENDPOINT: httpUrl.optional(),
  /** Static S3 credentials for SeaweedFS. Unset in AWS, which uses the service's role. */
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: secret(16).optional(),
};
