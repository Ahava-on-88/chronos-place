import { randomBytes } from 'node:crypto';
import { RedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedis, redisFromConfig, type TokenSource } from '../src/index.js';

/** Testcontainers (needs Docker), or an existing server when TEST_REDIS_URL is set. */
let url: string;
let admin: Redis;
let stop: () => Promise<void> = () => Promise.resolve();

beforeAll(async () => {
  const external = process.env['TEST_REDIS_URL'];
  if (external) url = external;
  else {
    const container = await new RedisContainer('redis:7-alpine').start();
    url = container.getConnectionUrl();
    stop = async () => {
      await container.stop();
    };
  }
  admin = new Redis(url);
}, 120_000);
afterAll(async () => {
  await admin.acl('DELUSER', 'iam-test');
  await admin.quit();
  await stop();
});

/** Stands in for ElastiCache: each token is a new password the server is told to accept. */
class RotatingTokens implements TokenSource {
  readonly user = 'iam-test';
  issued = 0;

  async token(): Promise<string> {
    this.issued += 1;
    const token = randomBytes(16).toString('hex');
    await admin.acl('SETUSER', this.user, 'on', 'resetpass', `>${token}`, '~*', '+@all');
    return token;
  }
}

describe('Redis IAM sign-in (ADR-0033)', () => {
  it('signs in with a fresh token on every connection, reconnects included', async () => {
    const tokens = new RotatingTokens();
    const client = createRedis(url, { maxRetriesPerRequest: 2 }, tokens);
    // A command sent before the first connection is up waits for the signed-in connection.
    expect(await client.set('iam:key', 'v')).toBe('OK');
    expect(await client.acl('WHOAMI')).toBe('iam-test');
    expect(tokens.issued).toBe(1);

    // ElastiCache closes IAM connections after 12 hours; the old token no longer works by then.
    await admin.client('KILL', 'USER', 'iam-test');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await client.get('iam:key')).toBe('v');
    expect(tokens.issued).toBe(2);
    await client.quit();
  });

  it('refuses IAM sign-in over plain TCP', () => {
    expect(() =>
      redisFromConfig('redis://cache:6379', {
        REDIS_IAM_USER: 'chronos-dev-app',
        REDIS_IAM_CACHE_NAME: 'chronos-dev-redis',
        AWS_REGION: 'af-south-1',
      }),
    ).toThrow(/rediss/);
  });

  it('uses the URL as given without IAM settings (local)', async () => {
    const client = redisFromConfig(url, {});
    expect(await client.ping()).toBe('PONG');
    await client.quit();
  });
});
