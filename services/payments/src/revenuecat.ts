import { z } from 'zod';

/** Plans (PRD pricing). Safety, reporting, verification and privacy controls are free on every plan. */
export const TIERS = ['free', 'plus', 'premium'] as const;
export type Tier = (typeof TIERS)[number];

/**
 * The part of a RevenueCat webhook this service reads. Everything else (subscriber attributes,
 * prices, store ids) is dropped at the edge and never stored or logged.
 */
export const revenueCatWebhook = z.object({
  event: z.object({
    id: z.string().min(1).max(128),
    type: z.string().min(1).max(64),
    app_user_id: z.string().max(128).optional(),
    entitlement_ids: z.array(z.string().max(64)).max(20).nullish(),
    expiration_at_ms: z.number().int().nonnegative().nullish(),
    event_timestamp_ms: z.number().int().nonnegative(),
    environment: z.enum(['SANDBOX', 'PRODUCTION']),
  }),
});
export type RevenueCatEvent = z.infer<typeof revenueCatWebhook>['event'];

/** Events after which the member holds whatever the event's entitlements say, until expiry. */
const GRANTING = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'UNCANCELLATION',
  'NON_RENEWING_PURCHASE',
  'PRODUCT_CHANGE',
  'SUBSCRIPTION_EXTENDED',
  'TEMPORARY_ENTITLEMENT_GRANT',
  'REFUND_REVERSED',
  // Cancelling stops renewal, and a billing issue starts a grace period: access lasts until expiry.
  'CANCELLATION',
  'BILLING_ISSUE',
]);

export interface EntitlementChange {
  tier: Tier;
  /** Null: no end date (a lifetime purchase, or free). */
  expiresAt: Date | null;
}

/**
 * What an event means for the member's plan, or null when it changes nothing here (TEST, TRANSFER,
 * SUBSCRIPTION_PAUSED, invoices and any type RevenueCat adds later). Entitlement identifiers in
 * RevenueCat are named after the plans: "plus" and "premium".
 */
export function entitlementFrom(event: RevenueCatEvent): EntitlementChange | null {
  if (event.type === 'EXPIRATION') return { tier: 'free', expiresAt: null };
  if (!GRANTING.has(event.type)) return null;
  const ids = event.entitlement_ids ?? [];
  const tier: Tier = ids.includes('premium') ? 'premium' : ids.includes('plus') ? 'plus' : 'free';
  const expiresAt =
    tier === 'free' || event.expiration_at_ms == null ? null : new Date(event.expiration_at_ms);
  return { tier, expiresAt };
}

/** The plan in force at `now`: a paid plan past its end date is free. */
export function effectiveTier(tier: Tier, expiresAt: Date | null, now: Date): Tier {
  return expiresAt !== null && expiresAt <= now ? 'free' : tier;
}
