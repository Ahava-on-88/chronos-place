import { Tier } from '@chronos/contracts/payments';
import { createLogger } from '@chronos/logger';
import { describe, expect, it } from 'vitest';
import { InMemoryRateLimitStore } from '../src/limits/rate-limit.js';
import { PLAN_CACHE_MS, PLAN_LIMITS, Plans } from '../src/plans/plans.js';

const logger = createLogger({ service: 'gateway', destination: { write: () => undefined } });
const A = '11111111-1111-4111-8111-111111111111';

const plans = (tier: number | Error, now: () => number = Date.now) => {
  const calls: object[] = [];
  const subject = new Plans({
    payments: {
      call: <T>(_method: string, request: object): Promise<T> => {
        calls.push(request);
        return tier instanceof Error ? Promise.reject(tier) : Promise.resolve({ tier } as T);
      },
    },
    store: new InMemoryRateLimitStore(),
    logger,
    now,
  });
  return { subject, calls };
};

const likes = async (subject: Plans, n: number) => {
  for (let i = 0; i < n; i += 1) await subject.countLike(A);
};

describe('plans', () => {
  it('reads the tier from payments and caches it briefly', async () => {
    let now = 0;
    const { subject, calls } = plans(Tier.TIER_PLUS, () => now);
    expect(await subject.tierOf(A)).toBe('plus');
    expect(await subject.tierOf(A)).toBe('plus');
    expect(calls).toHaveLength(1);
    now = PLAN_CACHE_MS;
    await subject.tierOf(A);
    expect(calls).toHaveLength(2);
  });

  it('treats a member as Free when payments cannot answer', async () => {
    expect(await plans(new Error('down')).subject.tierOf(A)).toBe('free');
    expect(await plans(Tier.TIER_UNSPECIFIED).subject.tierOf(A)).toBe('free');
  });

  it('stops a Free member at the daily limit', async () => {
    const { subject } = plans(Tier.TIER_FREE);
    await likes(subject, PLAN_LIMITS.freeLikesPerDay);
    await expect(subject.countLike(A)).rejects.toMatchObject({
      extensions: { code: 'LIKE_LIMIT_REACHED' },
    });
  });

  it('gives Free likes back at midnight South African time', async () => {
    // 21:59:59 UTC is 23:59:59 in South Africa; a second later is a new day there.
    let now = Date.UTC(2026, 11, 15, 21, 59, 59);
    const { subject } = plans(Tier.TIER_FREE, () => now);
    await likes(subject, PLAN_LIMITS.freeLikesPerDay);
    await expect(subject.countLike(A)).rejects.toThrow();
    now += 1000;
    await expect(subject.countLike(A)).resolves.toBeUndefined();
  });

  it('never limits Plus or Premium', async () => {
    for (const tier of [Tier.TIER_PLUS, Tier.TIER_PREMIUM]) {
      await likes(plans(tier).subject, PLAN_LIMITS.freeLikesPerDay * 2);
    }
  });
});
