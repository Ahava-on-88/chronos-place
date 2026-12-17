import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { PgSubscriptionStore } from '../src/subscription-store.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

const pair = (): [string, string] => {
  const ids = [randomUUID(), randomUUID()].sort();
  return [ids[0] ?? '', ids[1] ?? ''];
};
const sub = (endpoint: string) => ({ endpoint, p256dh: 'p256dh', auth: 'auth' });
const waitFor = async (check: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 50; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met');
};

describe('notifications service', () => {
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;
  let store: PgSubscriptionStore;

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    store = new PgSubscriptionStore(drizzle(db.pool));
    service = await startService(db.url);
  });
  afterAll(async () => {
    await service.stop();
    await db.stop();
  });

  it('is live and ready', async () => {
    expect((await fetch(`${service.http}/healthz`)).status).toBe(200);
    expect((await fetch(`${service.http}/readyz`)).status).toBe(200);
  });

  it('pushes "You have a new match" to both members once, even if the event is redelivered', async () => {
    const [a, b] = pair();
    await store.add(a, sub(`https://push.example.test/${a}`));
    await store.add(b, sub(`https://push.example.test/${b}`));
    const event = createEvent('match.created', 'matching', {
      matchId: randomUUID(),
      accountIds: [a, b],
    });

    await service.bus.publish('match.created', event.data.matchId, event);
    await service.bus.publish('match.created', event.data.matchId, event);
    await service.bus.drain();

    const mine = service.sender.sent.filter(
      (s) => s.endpoint.endsWith(a) || s.endpoint.endsWith(b),
    );
    expect(mine).toHaveLength(2);
    expect(new Set(mine.map((s) => s.message.body))).toEqual(new Set(['You have a new match']));
  });

  it('erases subscriptions and confirms the erasure', async () => {
    const [a] = pair();
    await store.add(a, sub(`https://push.example.test/erase-${a}`));
    const event = createEvent('account.erasure_requested', 'identity', {
      accountId: a,
      requestedAt: new Date().toISOString(),
    });

    await service.bus.publish('account.erasure_requested', a, event);
    await service.bus.drain();

    expect(await store.listFor(a)).toEqual([]);
    await waitFor(() =>
      service.bus.published.some(
        (p) =>
          p.topic === 'account.erasure_confirmed' &&
          JSON.stringify(p.event).includes(a) &&
          JSON.stringify(p.event).includes('"notifications"'),
      ),
    );
  });
});
