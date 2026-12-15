import { Tier as WireTier } from '@chronos/contracts/payments';
import type { Logger } from '@chronos/logger';
import { GraphQLError } from 'graphql';
import type { RateLimitStore } from '../limits/rate-limit.js';

export type PlanTier = 'free' | 'plus' | 'premium';

/**
 * Plan limits (PRD "Monetisation", TASKS M6.3). The number of free likes is not in the PRD yet:
 * 25 is a placeholder until the product decision is made, and changing it changes nothing else.
 * Safety, reporting, verification and privacy controls never read a plan (PRD "Pricing ethics").
 */
export const PLAN_LIMITS = {
  freeLikesPerDay: 25,
} as const;

/** How long a member's plan is cached. A purchase shows within this time. */
export const PLAN_CACHE_MS = 60_000;

/** Likes reset at midnight South African time (UTC+2, no daylight saving), the launch market. */
const DAY_OFFSET_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const FROM_WIRE = new Map<number, PlanTier>([
  [WireTier.TIER_FREE, 'free'],
  [WireTier.TIER_PLUS, 'plus'],
  [WireTier.TIER_PREMIUM, 'premium'],
]);

export interface PlanLookup {
  call: <T>(method: string, request: object) => Promise<T>;
}

/** A member's plan, read from the payments service, and the limits that follow from it. */
export class Plans {
  readonly #payments: PlanLookup;
  readonly #store: RateLimitStore;
  readonly #logger: Logger;
  readonly #now: () => number;
  readonly #cache = new Map<string, { tier: PlanTier; at: number }>();

  constructor(options: {
    payments: PlanLookup;
    store: RateLimitStore;
    logger: Logger;
    now?: () => number;
  }) {
    this.#payments = options.payments;
    this.#store = options.store;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
  }

  /** The plan in force now. When payments cannot answer, Free: paid features wait, nothing breaks. */
  async tierOf(accountId: string): Promise<PlanTier> {
    const cached = this.#cache.get(accountId);
    if (cached && this.#now() - cached.at < PLAN_CACHE_MS) return cached.tier;
    let tier: PlanTier = 'free';
    try {
      const plan = await this.#payments.call<{ tier: number }>('getEntitlement', { accountId });
      tier = FROM_WIRE.get(plan.tier) ?? 'free';
    } catch (err) {
      this.#logger.warn({ err }, 'plan lookup failed');
    }
    this.#cache.set(accountId, { tier, at: this.#now() });
    if (this.#cache.size > 50_000) this.#cache.clear();
    return tier;
  }

  /** Counts one like; refuses a Free member past the daily limit. Plus and Premium are unlimited. */
  async countLike(accountId: string): Promise<void> {
    if ((await this.tierOf(accountId)) !== 'free') return;
    const shifted = this.#now() + DAY_OFFSET_MS;
    const day = Math.floor(shifted / DAY_MS);
    const untilMidnight = Math.max(1, Math.ceil(((day + 1) * DAY_MS - shifted) / 1000));
    const { count, resetSeconds } = await this.#store.hit(
      `daily-like:${String(day)}:${accountId}`,
      untilMidnight,
    );
    if (count > PLAN_LIMITS.freeLikesPerDay) {
      throw new GraphQLError("You've used today's likes. You'll have more at midnight.", {
        extensions: { code: 'LIKE_LIMIT_REACHED', retryAfterSeconds: resetSeconds },
      });
    }
  }
}
