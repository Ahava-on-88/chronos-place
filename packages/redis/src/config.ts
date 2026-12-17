import { z } from 'zod';

/**
 * Settings that turn on IAM sign-in (ADR-0033). Deployed environments set both (AWS_REGION comes from
 * the shared base settings); locally neither is set and REDIS_URL is used as given. Add these to a service's config next to REDIS_URL.
 */
export const redisIamConfig = {
  /** ElastiCache IAM user (its id and name are the same). */
  REDIS_IAM_USER: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .optional(),
  /** Serverless cache name, e.g. chronos-dev-redis. */
  REDIS_IAM_CACHE_NAME: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .optional(),
};

export interface RedisIamSettings {
  REDIS_IAM_USER?: string | undefined;
  REDIS_IAM_CACHE_NAME?: string | undefined;
  AWS_REGION?: string | undefined;
}

/** The IAM settings, if any were given. Half a configuration is refused, never ignored. */
export function iamSettings(
  config: RedisIamSettings,
): { user: string; cacheName: string; region: string } | undefined {
  const { REDIS_IAM_USER: user, REDIS_IAM_CACHE_NAME: cacheName, AWS_REGION: region } = config;
  if (user === undefined && cacheName === undefined) return undefined;
  if (user === undefined || cacheName === undefined || region === undefined)
    throw new Error('REDIS_IAM_USER, REDIS_IAM_CACHE_NAME and AWS_REGION must be set together');
  return { user, cacheName, region };
}
