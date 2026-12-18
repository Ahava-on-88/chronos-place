import { defaultProvider } from '@aws-sdk/credential-provider-node';
import type { Redis } from 'ioredis';
import { iamSettings, type RedisIamSettings } from './config.js';
import { type CredentialProvider, IamTokenSource } from './iam-token.js';
import { createRedis, type ClientOptions } from './redis.js';

export { iamSettings, redisIamConfig, type RedisIamSettings } from './config.js';
export {
  type AwsCredentials,
  type CredentialProvider,
  type IamAuthOptions,
  IamTokenSource,
  TOKEN_LIFETIME_SECONDS,
  TOKEN_REUSE_MS,
} from './iam-token.js';
export { type ClientOptions, createRedis, type TokenSource } from './redis.js';

/**
 * The Redis client for a service: IAM sign-in when the service's config sets it (deployed), the
 * URL as given otherwise (local and tests). `credentials` is for tests.
 */
export function redisFromConfig(
  url: string,
  config: RedisIamSettings,
  options: ClientOptions = {},
  credentials?: CredentialProvider,
): Redis {
  const iam = iamSettings(config);
  if (!iam) return createRedis(url, options);
  // IAM tokens are bearer credentials: never send one over plain TCP.
  if (!url.startsWith('rediss://')) throw new Error('IAM sign-in needs a rediss:// REDIS_URL');
  return createRedis(
    url,
    options,
    new IamTokenSource({ ...iam, credentials: credentials ?? defaultProvider() }),
  );
}
