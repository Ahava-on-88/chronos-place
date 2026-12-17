import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { iamSettings, IamTokenSource, TOKEN_REUSE_MS } from '../src/index.js';

// AWS's documented example keys: not real credentials.
const credentials = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  sessionToken: 'session/token+with=symbols',
};
const NOW = new Date('2026-12-17T10:00:00.000Z');

/** An independent SigV4 presign of the ElastiCache connect request, to check the library's. */
function expectedSignature(query: URLSearchParams): string {
  const enc = (v: string) =>
    encodeURIComponent(v).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const canonicalQuery = [...query.entries()]
    .filter(([k]) => k !== 'X-Amz-Signature')
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [
    'GET',
    '/',
    canonicalQuery,
    'host:chronos-dev-redis\n',
    'host',
    createHash('sha256').update('').digest('hex'),
  ].join('\n');
  const scope = '20261217/af-south-1/elasticache/aws4_request';
  const toSign = [
    'AWS4-HMAC-SHA256',
    '20261217T100000Z',
    scope,
    createHash('sha256').update(canonical).digest('hex'),
  ].join('\n');
  let key: Buffer = createHmac('sha256', `AWS4${credentials.secretAccessKey}`)
    .update('20261217')
    .digest();
  for (const part of ['af-south-1', 'elasticache', 'aws4_request'])
    key = createHmac('sha256', key).update(part).digest();
  return createHmac('sha256', key).update(toSign).digest('hex');
}

const source = (now: () => Date = () => NOW) =>
  new IamTokenSource({
    user: 'chronos-dev-app',
    cacheName: 'chronos-dev-redis',
    region: 'af-south-1',
    credentials: () => Promise.resolve(credentials),
    now,
  });

describe('ElastiCache IAM sign-in tokens (ADR-0033)', () => {
  it('is a SigV4 presigned connect request for the cache and user, valid 15 minutes', async () => {
    const token = await source().token();
    expect(token.startsWith('chronos-dev-redis/?')).toBe(true);
    const query = new URLSearchParams(token.slice('chronos-dev-redis/?'.length));
    expect(Object.fromEntries(query)).toMatchObject({
      Action: 'connect',
      User: 'chronos-dev-app',
      ResourceType: 'ServerlessCache',
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': 'AKIDEXAMPLE/20261217/af-south-1/elasticache/aws4_request',
      'X-Amz-Date': '20261217T100000Z',
      'X-Amz-Expires': '900',
      'X-Amz-SignedHeaders': 'host',
      'X-Amz-Security-Token': credentials.sessionToken,
    });
    expect(query.get('X-Amz-Signature')).toBe(expectedSignature(query));
    // No secret key in the token, and every reserved character encoded.
    expect(token).not.toContain(credentials.secretAccessKey);
    expect(token).not.toMatch(/[+ ]/);
  });

  it('reuses a token for 10 minutes, then signs a new one', async () => {
    let now = NOW;
    const tokens = source(() => now);
    const first = await tokens.token();
    now = new Date(NOW.getTime() + TOKEN_REUSE_MS - 1);
    expect(await tokens.token()).toBe(first);
    now = new Date(NOW.getTime() + TOKEN_REUSE_MS);
    expect(await tokens.token()).not.toBe(first);
  });
});

describe('IAM settings', () => {
  it('are off when none is set, and refused when only some are', () => {
    expect(iamSettings({})).toBeUndefined();
    expect(
      iamSettings({
        REDIS_IAM_USER: 'chronos-dev-app',
        REDIS_IAM_CACHE_NAME: 'chronos-dev-redis',
        AWS_REGION: 'af-south-1',
      }),
    ).toEqual({ user: 'chronos-dev-app', cacheName: 'chronos-dev-redis', region: 'af-south-1' });
    expect(() => iamSettings({ REDIS_IAM_USER: 'chronos-dev-app' })).toThrow(/set together/);
    expect(() => iamSettings({ REDIS_IAM_USER: 'a', REDIS_IAM_CACHE_NAME: 'b' })).toThrow(
      /set together/,
    );
  });
});
