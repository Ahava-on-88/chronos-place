import { createHmac } from 'node:crypto';
import { CHAT_LIMITS, REPORT_LIMITS } from '@chronos/contracts/chat';
import { GraphQLError } from 'graphql';
import type { Redis } from 'ioredis';

/** Approved limits (ADR-0021, decision a). Changing them is a product decision. */
export const RATE_LIMITS = {
  /** Shared IPs (mobile carriers, offices) are why this is not lower. */
  perIp: { limit: 300, windowSeconds: 60 },
  perAccount: { limit: 600, windowSeconds: 60 },
  /**
   * Photo uploads started, per member (approved 2026-11-25, ADR-0024). Each completion re-encodes
   * three sizes, and the 6-photo cap does not stop delete-and-re-upload loops.
   */
  photoUploadsPerAccount: { limit: 20, windowSeconds: 60 * 60 },
  /** "Download my data", per member (approved 2026-11-26, ADR-0025 c). */
  dataExportsPerAccount: { limit: 5, windowSeconds: 60 * 60 },
  /** Health reads by a member, own and others' (M2.8): slows scraping of other members' health. */
  healthReadsPerAccount: { limit: 120, windowSeconds: 10 * 60 },
  /** Health changes by a member: profile, visibility, filters, shares (M2.8). */
  healthWritesPerAccount: { limit: 60, windowSeconds: 60 * 60 },
  /** Chat messages sent by a member (approved 2026-11-29, ADR-0029 h). */
  chatSendsPerAccount: { limit: CHAT_LIMITS.sendsPerMinute, windowSeconds: 60 },
  /** Reports made by a member (approved 2026-12-01, ADR-0031 f). */
  reportsPerAccount: { limit: REPORT_LIMITS.perHour, windowSeconds: 60 * 60 },
} as const;

export interface RateLimitStore {
  /** Counts one request in a fixed window and returns the count so far and the seconds left. */
  hit(key: string, windowSeconds: number): Promise<{ count: number; resetSeconds: number }>;
}

// INCR and EXPIRE together, so a window never loses its expiry.
const HIT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

export class RedisRateLimitStore implements RateLimitStore {
  readonly #redis: Redis;

  constructor(redis: Redis) {
    this.#redis = redis;
  }

  async hit(key: string, windowSeconds: number): Promise<{ count: number; resetSeconds: number }> {
    const [count, resetSeconds] = (await this.#redis.eval(
      HIT,
      1,
      `gateway:rl:v1:${key}`,
      String(windowSeconds),
    )) as [number, number];
    return { count, resetSeconds };
  }
}

export class InMemoryRateLimitStore implements RateLimitStore {
  readonly #windows = new Map<string, { count: number; until: number }>();

  hit(key: string, windowSeconds: number): Promise<{ count: number; resetSeconds: number }> {
    const now = Date.now();
    let window = this.#windows.get(key);
    if (!window || window.until <= now) {
      window = { count: 0, until: now + windowSeconds * 1000 };
      this.#windows.set(key, window);
    }
    window.count += 1;
    return Promise.resolve({
      count: window.count,
      resetSeconds: Math.ceil((window.until - now) / 1000),
    });
  }
}

/**
 * Per-IP and per-account request limits, checked before any work is done. IPs are personal data,
 * so their keys are keyed hashes, never the address (CLAUDE.md rule 3: no personal data in cache keys).
 */
export class RateLimiter {
  readonly #store: RateLimitStore;
  readonly #key: Buffer;

  constructor(store: RateLimitStore, hashKey: Uint8Array) {
    if (hashKey.length < 32) throw new Error('rate limit hash key must be at least 32 bytes');
    this.#store = store;
    this.#key = Buffer.from(hashKey);
  }

  /** Counts one photo upload started by the member; refuses past the hourly limit. */
  async checkPhotoUpload(accountId: string): Promise<void> {
    const { limit, windowSeconds } = RATE_LIMITS.photoUploadsPerAccount;
    const { count, resetSeconds } = await this.#store.hit(
      `photo-upload:${accountId}`,
      windowSeconds,
    );
    if (count > limit) {
      throw new GraphQLError('You have added a lot of photos recently. Try again later.', {
        extensions: { code: 'RATE_LIMITED', retryAfterSeconds: resetSeconds },
      });
    }
  }

  /** Counts one health read (own or another member's); refuses past the limit. */
  async checkHealthRead(accountId: string): Promise<void> {
    await this.#healthLimit('health-read', accountId, RATE_LIMITS.healthReadsPerAccount);
  }

  /** Counts one health change; refuses past the hourly limit. */
  async checkHealthWrite(accountId: string): Promise<void> {
    await this.#healthLimit('health-write', accountId, RATE_LIMITS.healthWritesPerAccount);
  }

  async #healthLimit(
    kind: string,
    accountId: string,
    { limit, windowSeconds }: { limit: number; windowSeconds: number },
  ): Promise<void> {
    const { count, resetSeconds } = await this.#store.hit(`${kind}:${accountId}`, windowSeconds);
    if (count > limit) {
      // Generic on purpose: the message must not imply health (CLAUDE.md rule 3).
      throw new GraphQLError('Too many requests. Try again later.', {
        extensions: { code: 'RATE_LIMITED', retryAfterSeconds: resetSeconds },
      });
    }
  }

  /** Counts one chat message sent by the member; refuses past 30 a minute (ADR-0029 h). */
  async checkChatSend(accountId: string): Promise<void> {
    const { limit, windowSeconds } = RATE_LIMITS.chatSendsPerAccount;
    const { count, resetSeconds } = await this.#store.hit(`chat-send:${accountId}`, windowSeconds);
    if (count > limit) {
      throw new GraphQLError("You're sending messages very quickly. Please wait a moment.", {
        extensions: { code: 'RATE_LIMITED', retryAfterSeconds: resetSeconds },
      });
    }
  }

  /** Counts one report by the member; refuses past 10 an hour (ADR-0031 f). */
  async checkReport(accountId: string): Promise<void> {
    const { limit, windowSeconds } = RATE_LIMITS.reportsPerAccount;
    const { count, resetSeconds } = await this.#store.hit(`report:${accountId}`, windowSeconds);
    if (count > limit) {
      throw new GraphQLError("You've sent a lot of reports recently. Try again later.", {
        extensions: { code: 'RATE_LIMITED', retryAfterSeconds: resetSeconds },
      });
    }
  }

  /** Counts one data export by the member; refuses past the hourly limit. */
  async checkDataExport(accountId: string): Promise<void> {
    const { limit, windowSeconds } = RATE_LIMITS.dataExportsPerAccount;
    const { count, resetSeconds } = await this.#store.hit(
      `data-export:${accountId}`,
      windowSeconds,
    );
    if (count > limit) {
      throw new GraphQLError(
        'You have downloaded your data a few times recently. Try again later.',
        {
          extensions: { code: 'RATE_LIMITED', retryAfterSeconds: resetSeconds },
        },
      );
    }
  }

  async check(ip: string, accountId: string | undefined): Promise<void> {
    const ipKey = createHmac('sha256', this.#key).update(`ip\0${ip}`).digest('hex');
    const checks: [string, { limit: number; windowSeconds: number }][] = [
      [`ip:${ipKey}`, RATE_LIMITS.perIp],
    ];
    if (accountId !== undefined) checks.push([`account:${accountId}`, RATE_LIMITS.perAccount]);
    let wait = 0;
    for (const [key, { limit, windowSeconds }] of checks) {
      const { count, resetSeconds } = await this.#store.hit(key, windowSeconds);
      if (count > limit) wait = Math.max(wait, resetSeconds);
    }
    if (wait > 0) {
      throw new GraphQLError('Too many requests. Try again shortly.', {
        extensions: { code: 'RATE_LIMITED', retryAfterSeconds: wait, http: { status: 429 } },
      });
    }
  }
}
