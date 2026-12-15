import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { PgSubscriptionStore } from '../src/subscription-store.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

/**
 * Pushes may only carry the approved generic texts (spec 9). The harness also plants health text in
 * a push endpoint, the one free-text value this service holds, and checks it never reaches logs,
 * events or the pushes themselves.
 */
describe('notifications privacy', () => {
  const privacy = usePrivacyHarness();
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, {
      logger: createLogger({
        service: 'notifications',
        level: 'trace',
        destination: {
          write: (line: string) => {
            privacy.logs.destination.write(line);
          },
        },
      }),
    });
  });
  afterAll(async () => {
    await service.stop();
    await db.stop();
  });

  it('sends generic texts only and never leaks what it stores', async () => {
    const ids = [randomUUID(), randomUUID()].sort();
    const a = ids[0] ?? '';
    const b = ids[1] ?? '';
    const store = new PgSubscriptionStore(drizzle(db.pool));
    const health = encodeURIComponent(privacy.markers.healthText());
    await store.add(a, { endpoint: `https://push.example.test/${health}`, p256dh: 'k', auth: 'k' });
    await store.add(b, { endpoint: `https://push.example.test/ok-${b}`, p256dh: 'k', auth: 'k' });
    const match = createEvent('match.created', 'matching', {
      matchId: randomUUID(),
      accountIds: [a, b],
    });
    const erase = createEvent('account.erasure_requested', 'identity', {
      accountId: a,
      requestedAt: new Date().toISOString(),
    });

    await service.bus.publish('match.created', match.data.matchId, match);
    await service.bus.publish('account.erasure_requested', a, erase);
    await service.bus.drain();
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    for (const { message } of service.sender.sent) {
      privacy.notifications.send({
        channel: 'push',
        to: 'device',
        title: message.title,
        body: message.body,
      });
    }
    for (const { topic, key, event } of service.bus.published)
      privacy.events.publish(topic, event, key);
  });
});
