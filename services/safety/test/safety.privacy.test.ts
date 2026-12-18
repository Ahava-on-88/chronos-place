import { randomUUID } from 'node:crypto';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService, wire } from './support/service.js';

/**
 * A trusted contact's name and address, and the name the member gives, are personal data. The
 * harness plants markers in them and checks none reach logs or events, including on refusals.
 */
describe('safety privacy', () => {
  const privacy = usePrivacyHarness();
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;
  let clock = Date.now();

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, {
      now: () => new Date(clock),
      logger: createLogger({
        service: 'safety',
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

  it('keeps contact details, names and plans out of logs and events', async () => {
    const accountId = randomUUID();
    const request = {
      accountId,
      contactName: privacy.markers.healthText(),
      contactEmail: privacy.markers.email(),
      memberName: privacy.markers.healthText(),
    };
    await call(service.client.setTrustedContact(request));
    await call(service.client.confirmTrustedContact({ token: service.lastToken() }));
    // Refusals too: a bad address and a bad token.
    await call(
      service.client.setTrustedContact({ ...request, contactEmail: privacy.markers.secret() }),
    ).catch(() => undefined);
    await call(service.client.confirmTrustedContact({ token: privacy.markers.secret() })).catch(
      () => undefined,
    );
    // A check-in whose plans name the member's health, shared and then missed.
    await call(
      service.client.startCheckIn({
        accountId,
        dueAt: wire(new Date(clock + 60 * 60 * 1000)),
        details: privacy.markers.healthText(),
        shareNow: true,
      }),
    );
    clock += 2 * 60 * 60 * 1000;
    await service.alertDue();
    await call(service.client.checkInSafe({ accountId }));
    await call(
      service.client.startCheckIn({
        accountId,
        dueAt: wire(new Date(clock + 60 * 60 * 1000)),
        details: `${privacy.markers.healthText()}\u0000`,
      }),
    ).catch(() => undefined);
    await call(service.client.removeTrustedContact({ accountId }));
    expect(service.email.sent).toHaveLength(4);
    for (const { topic, key, event } of service.bus.published)
      privacy.events.publish(topic, event, key);
  });
});
