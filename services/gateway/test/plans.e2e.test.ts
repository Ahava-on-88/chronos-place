import { readFileSync } from 'node:fs';
import { Tier } from '@chronos/contracts/payments';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '../src/plans/plans.js';
import { AccountStatus, FakeIdentity } from './support/fake-identity.js';
import { FakeMatching, FakePayments } from './support/fake-matching.js';
import { FakeProfile } from './support/fake-profile.js';
import { codes, gql, startGateway, type TestGateway } from './support/gateway.js';

const identity = new FakeIdentity();
const profile = new FakeProfile();
const matching = new FakeMatching();
const payments = new FakePayments();
let gateway: TestGateway;
let n = 0;
const member = () => {
  n += 1;
  const id = `abababab-abab-4bab-8bab-${String(n).padStart(12, '0')}`;
  identity.statuses.set(id, AccountStatus.ACCOUNT_STATUS_ACTIVE);
  return id;
};
const as = async (id: string) => ({ cookie: `chronos_access=${await identity.token(id)}` });
const OTHER = 'cdcdcdcd-cdcd-4dcd-8dcd-000000000001';
const MATCH = 'efefefef-efef-4fef-8fef-000000000001';
const LIKE = `mutation($a: ID!) { like(accountId: $a) { matched } }`;
const tiers = new Map<string, number>();

beforeAll(async () => {
  await Promise.all([identity.start(), profile.start(), matching.start(), payments.start()]);
  gateway = await startGateway(identity, { profile, matching, payments });
  profile.handlers.set('getCatalogue', () => ({ prompts: [] }));
  profile.handlers.set('getPublicProfiles', (r) => ({
    profiles: (r['accountIds'] as string[]).map((accountId) => ({
      accountId,
      displayName: 'Synthetic member',
      age: 30,
      bio: '',
      areaLabel: 'Durban',
      prompts: [],
      verified: false,
      photos: [],
    })),
  }));
  matching.handlers.set('like', () => ({ matched: false, matchId: '' }));
  for (const method of ['pass', 'block', 'unblock', 'unmatch'])
    matching.handlers.set(method, () => ({}));
  payments.handlers.set('getEntitlement', (r) => ({
    tier: tiers.get(r['accountId'] as string) ?? Tier.TIER_FREE,
  }));
});

beforeEach(() => {
  payments.calls.length = 0;
  matching.calls.length = 0;
});

afterAll(async () => {
  await gateway.service.shutdown('test');
  await Promise.all([identity.stop(), profile.stop(), matching.stop(), payments.stop()]);
});

describe('plan limits (M6.3)', () => {
  it('stops a Free member after the daily likes, without asking matching', async () => {
    const auth = await as(member());
    for (let i = 0; i < PLAN_LIMITS.freeLikesPerDay; i += 1) {
      expect(codes(await gql(gateway.url, LIKE, { ...auth, variables: { a: OTHER } }))).toEqual([]);
    }
    const before = matching.calls.length;
    const refused = await gql(gateway.url, LIKE, { ...auth, variables: { a: OTHER } });
    expect(codes(refused)).toEqual(['LIKE_LIMIT_REACHED']);
    expect(matching.calls.length).toBe(before);
  });

  it('lets a Plus member like past the Free limit', async () => {
    const id = member();
    tiers.set(id, Tier.TIER_PLUS);
    const auth = await as(id);
    for (let i = 0; i <= PLAN_LIMITS.freeLikesPerDay; i += 1) {
      expect(codes(await gql(gateway.url, LIKE, { ...auth, variables: { a: OTHER } }))).toEqual([]);
    }
  });

  it('never reads a plan to pass, block, unblock or unmatch, even past the like limit', async () => {
    const auth = await as(member());
    for (const q of [
      `mutation($a: ID!) { pass(accountId: $a) }`,
      `mutation($a: ID!) { block(accountId: $a) }`,
      `mutation($a: ID!) { unblock(accountId: $a) }`,
    ]) {
      expect(codes(await gql(gateway.url, q, { ...auth, variables: { a: OTHER } }))).toEqual([]);
    }
    const unmatch = `mutation($m: ID!) { unmatch(matchId: $m) }`;
    expect(codes(await gql(gateway.url, unmatch, { ...auth, variables: { m: MATCH } }))).toEqual(
      [],
    );
    expect(payments.calls).toEqual([]);
  });
});

describe('safety never checks a plan (PRD "Pricing ethics")', () => {
  // Reporting, verification, sign-in, health and privacy controls, data export and deletion.
  const SAFETY = [
    'src/graphql/report-resolvers.ts',
    'src/graphql/verification.ts',
    'src/verification/capture-route.ts',
    'src/graphql/identity-resolvers.ts',
    'src/graphql/health-resolvers.ts',
    'src/graphql/export-resolvers.ts',
    'src/graphql/chat-resolvers.ts',
    'src/auth/guard.ts',
  ];
  it.each(SAFETY)('%s reads no plan', (file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(source).not.toMatch(/plans|tierOf|countLike|payments|PaymentsClient/i);
  });

  it('profile reads the plan only to show it, and matching only to count likes', () => {
    const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(read('src/graphql/profile-resolvers.ts').match(/deps\.plans\./g)).toEqual([
      'deps.plans.',
    ]);
    expect(read('src/graphql/matching-resolvers.ts').match(/deps\.plans\.\w+/g)).toEqual([
      'deps.plans.countLike',
    ]);
  });
});
