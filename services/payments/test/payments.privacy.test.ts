import { randomUUID } from 'node:crypto';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

/**
 * RevenueCat webhooks carry subscriber attributes (email, phone, anything the app set). The harness
 * plants markers there and checks none reach logs, events or responses: the edge drops them.
 */
describe('payments privacy', () => {
  const privacy = usePrivacyHarness();
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, {
      logger: createLogger({
        service: 'payments',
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

  it('keeps subscriber attributes out of logs, events and responses', async () => {
    const event = {
      id: randomUUID(),
      type: 'INITIAL_PURCHASE',
      app_user_id: randomUUID(),
      entitlement_ids: ['plus'],
      expiration_at_ms: Date.now() + 86_400_000,
      event_timestamp_ms: Date.now(),
      environment: 'SANDBOX',
      subscriber_attributes: {
        $email: { value: privacy.markers.email() },
        $phoneNumber: { value: privacy.markers.phone() },
        note: { value: privacy.markers.healthText() },
      },
    };
    for (const body of [{ api_version: '1.0', event }, { event: { ...event, type: 7 } }]) {
      const res = await service.webhook(body);
      privacy.http.record(
        { method: 'POST', url: '/webhooks/revenuecat', status: res.status, body: await res.text() },
        { recordRequestUrl: false },
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    for (const { topic, key, event: e } of service.bus.published)
      privacy.events.publish(topic, e, key);
  });
});
