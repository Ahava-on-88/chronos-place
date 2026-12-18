import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { Tier } from '@chronos/contracts/payments';
import { firstValueFrom as call } from 'rxjs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { EntitlementStore } from '../src/entitlement-store.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

const DAY = 86_400_000;
const rc = (accountId: string, event: Record<string, unknown>) => ({
  api_version: '1.0',
  event: {
    id: randomUUID(),
    type: 'INITIAL_PURCHASE',
    app_user_id: accountId,
    entitlement_ids: ['plus'],
    expiration_at_ms: Date.now() + 30 * DAY,
    event_timestamp_ms: Date.now(),
    environment: 'SANDBOX',
    ...event,
  },
});
const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 50; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met');
};

describe('payments service', () => {
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;
  let store: EntitlementStore;
  const changes = (accountId: string) =>
    service.bus.published
      .filter((p) => p.topic === 'entitlement.changed' && p.key === accountId)
      .map((p) => (p.event as { data: { tier: string } }).data.tier);

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    store = new EntitlementStore(drizzle(db.pool));
    service = await startService(db.url);
  });
  afterAll(async () => {
    await service.stop();
    await db.stop();
  });

  it('refuses a webhook without the shared secret', async () => {
    const res = await service.webhook(rc(randomUUID(), {}), 'Bearer wrong');
    expect(res.status).toBe(401);
    expect(await service.webhook({ event: { nope: 1 } }).then((r) => r.status)).toBe(400);
  });

  it('applies a purchase once, then an expiration', async () => {
    const account = randomUUID();
    const purchase = rc(account, {});
    expect(await (await service.webhook(purchase)).json()).toEqual({ status: 'applied' });
    expect(await (await service.webhook(purchase)).json()).toEqual({ status: 'duplicate' });
    expect((await store.get(account)).tier).toBe('plus');

    const expiry = rc(account, { type: 'EXPIRATION', event_timestamp_ms: Date.now() + 1_000 });
    expect(await (await service.webhook(expiry)).json()).toEqual({ status: 'applied' });
    expect((await store.get(account)).tier).toBe('free');
    await waitFor(() => changes(account).length === 2);
    expect(changes(account)).toEqual(['plus', 'free']);
  });

  it('ignores an event older than the one already applied', async () => {
    const account = randomUUID();
    await service.webhook(rc(account, { entitlement_ids: ['premium'] }));
    const older = rc(account, { type: 'EXPIRATION', event_timestamp_ms: Date.now() - DAY });
    expect(await (await service.webhook(older)).json()).toEqual({ status: 'stale' });
    expect((await store.get(account)).tier).toBe('premium');
  });

  it('answers the plan over gRPC, Free for a member with no purchase', async () => {
    const account = randomUUID();
    expect((await call(service.client.getEntitlement({ accountId: account }))).tier).toBe(
      Tier.TIER_FREE,
    );
    await service.webhook(rc(account, { entitlement_ids: ['premium'] }));
    const plan = await call(service.client.getEntitlement({ accountId: account }));
    expect(plan.tier).toBe(Tier.TIER_PREMIUM);
    expect(plan.expiresAt).toBeDefined();
    await expect(call(service.client.getEntitlement({ accountId: 'nope' }))).rejects.toThrow();
  });

  it('ignores anonymous users and the other environment', async () => {
    expect(await (await service.webhook(rc('$RCAnonymousID:abc', {}))).json()).toEqual({
      status: 'ignored',
    });
    const account = randomUUID();
    await service.webhook(rc(account, { environment: 'PRODUCTION' }));
    expect((await store.get(account)).tier).toBe('free');
  });

  it('erases the plan record and confirms', async () => {
    const account = randomUUID();
    await service.webhook(rc(account, {}));
    const erase = createEvent('account.erasure_requested', 'identity', {
      accountId: account,
      requestedAt: new Date().toISOString(),
    });
    await service.bus.publish('account.erasure_requested', account, erase);
    await service.bus.drain();
    expect((await store.get(account)).tier).toBe('free');
    await waitFor(() =>
      service.bus.published.some(
        (p) => p.topic === 'account.erasure_confirmed' && p.key === account,
      ),
    );
  });
});
