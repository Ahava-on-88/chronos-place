import { describe, expect, it } from 'vitest';
import { effectiveTier, entitlementFrom, type RevenueCatEvent } from '../src/revenuecat.js';

const event = (overrides: Partial<RevenueCatEvent>): RevenueCatEvent => ({
  id: 'evt-1',
  type: 'INITIAL_PURCHASE',
  app_user_id: '00000000-0000-4000-8000-000000000001',
  entitlement_ids: ['plus'],
  expiration_at_ms: Date.UTC(2027, 0, 15),
  event_timestamp_ms: Date.UTC(2026, 11, 15),
  environment: 'SANDBOX',
  ...overrides,
});

describe('entitlementFrom', () => {
  it('grants the highest plan named until the expiry date', () => {
    expect(entitlementFrom(event({ entitlement_ids: ['plus', 'premium'] }))).toEqual({
      tier: 'premium',
      expiresAt: new Date(Date.UTC(2027, 0, 15)),
    });
  });

  it('keeps access after a cancellation or billing issue until expiry', () => {
    for (const type of ['CANCELLATION', 'BILLING_ISSUE']) {
      expect(entitlementFrom(event({ type }))?.tier).toBe('plus');
    }
  });

  it('drops to Free on expiration', () => {
    expect(entitlementFrom(event({ type: 'EXPIRATION' }))).toEqual({
      tier: 'free',
      expiresAt: null,
    });
  });

  it('treats unknown entitlements as Free and a lifetime purchase as no end date', () => {
    expect(entitlementFrom(event({ entitlement_ids: ['other'] }))?.tier).toBe('free');
    expect(
      entitlementFrom(event({ type: 'NON_RENEWING_PURCHASE', expiration_at_ms: null })),
    ).toEqual({
      tier: 'plus',
      expiresAt: null,
    });
  });

  it('ignores events that do not change the plan here', () => {
    for (const type of ['TEST', 'TRANSFER', 'SUBSCRIPTION_PAUSED', 'SOMETHING_NEW']) {
      expect(entitlementFrom(event({ type }))).toBeNull();
    }
  });
});

describe('effectiveTier', () => {
  const now = new Date(Date.UTC(2026, 11, 15));
  it('is Free once the end date has passed', () => {
    expect(effectiveTier('plus', new Date(Date.UTC(2026, 11, 14)), now)).toBe('free');
    expect(effectiveTier('plus', new Date(Date.UTC(2026, 11, 16)), now)).toBe('plus');
    expect(effectiveTier('premium', null, now)).toBe('premium');
  });
});
