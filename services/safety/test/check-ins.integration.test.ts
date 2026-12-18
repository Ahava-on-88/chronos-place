import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECK_IN_MAX_MS, CHECK_IN_MIN_MS } from '../src/check-in-store.js';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService, wire } from './support/service.js';

const HOUR = 60 * 60 * 1000;
const codeOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => status.OK,
    (err: unknown) => (err as { code?: number }).code,
  );

describe('safety service: check-ins', () => {
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;
  let clock = Date.parse('2026-12-19T17:00:00Z');
  const at = (ms: number) => wire(new Date(clock + ms));

  /** A member whose contact Lerato has agreed. */
  const memberWithContact = async () => {
    const accountId = randomUUID();
    await call(
      service.client.setTrustedContact({
        accountId,
        contactName: 'Lerato',
        contactEmail: 'lerato@example.test',
        memberName: 'Sam',
      }),
    );
    await call(service.client.confirmTrustedContact({ token: service.lastToken() }));
    return accountId;
  };
  const sentTo = () => service.email.sent.length;

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, { now: () => new Date(clock) });
  });
  afterAll(async () => {
    await service.stop();
    await db.stop();
  });

  it('needs a contact who agreed', async () => {
    const accountId = randomUUID();
    expect(
      await codeOf(call(service.client.startCheckIn({ accountId, dueAt: at(2 * HOUR) }))),
    ).toBe(status.FAILED_PRECONDITION);
    await call(
      service.client.setTrustedContact({
        accountId,
        contactName: 'Lerato',
        contactEmail: 'lerato@example.test',
        memberName: 'Sam',
      }),
    );
    expect(
      await codeOf(call(service.client.startCheckIn({ accountId, dueAt: at(2 * HOUR) }))),
    ).toBe(status.FAILED_PRECONDITION);
  });

  it('keeps the time between 15 minutes and 24 hours away', async () => {
    const accountId = await memberWithContact();
    for (const dueAt of [at(CHECK_IN_MIN_MS - 1000), at(CHECK_IN_MAX_MS + 1000), at(-HOUR)])
      expect(await codeOf(call(service.client.startCheckIn({ accountId, dueAt })))).toBe(
        status.INVALID_ARGUMENT,
      );
    expect(
      await codeOf(
        call(
          service.client.startCheckIn({ accountId, dueAt: at(2 * HOUR), details: 'x'.repeat(501) }),
        ),
      ),
    ).toBe(status.INVALID_ARGUMENT);
  });

  it('shares the plans only when asked, and allows one open check-in', async () => {
    const accountId = await memberWithContact();
    const before = sentTo();
    const started = await call(
      service.client.startCheckIn({
        accountId,
        dueAt: at(3 * HOUR),
        details: 'Coffee at the Rosebank market',
        shareNow: true,
      }),
    );
    expect(started.checkIn.details).toBe('Coffee at the Rosebank market');
    expect(sentTo()).toBe(before + 1);
    const plans = service.email.sent.at(-1);
    expect(plans?.to).toBe('lerato@example.test');
    expect(plans?.subject).toBe('Safety check-in: Sam shared their plans');
    expect(plans?.text).toContain('Coffee at the Rosebank market');
    expect(plans?.text).toContain('Saturday 19 December at 22:00');

    expect(
      await codeOf(call(service.client.startCheckIn({ accountId, dueAt: at(2 * HOUR) }))),
    ).toBe(status.ALREADY_EXISTS);
    const safety = await call(service.client.getSafety({ accountId }));
    expect(safety.checkIn?.id).toBe(started.checkIn.id);

    await call(service.client.cancelCheckIn({ accountId }));
    expect((await call(service.client.getSafety({ accountId }))).checkIn).toBeUndefined();
    await call(service.client.startCheckIn({ accountId, dueAt: at(2 * HOUR) }));
    expect(sentTo()).toBe(before + 1);
    await call(service.client.cancelCheckIn({ accountId }));
  });

  it('alerts the contact once when the time passes, and sends the all-clear', async () => {
    const accountId = await memberWithContact();
    await call(
      service.client.startCheckIn({ accountId, dueAt: at(HOUR), details: 'Dinner in Melville' }),
    );
    const before = sentTo();
    await service.alertDue();
    expect(sentTo()).toBe(before);

    clock += HOUR + 1000;
    await service.alertDue();
    await service.alertDue();
    expect(sentTo()).toBe(before + 1);
    const alert = service.email.sent.at(-1);
    expect(alert?.subject).toBe("Safety check-in: Sam hasn't checked in");
    expect(alert?.text).toContain('Dinner in Melville');
    expect(alert?.text).toContain('10111');
    expect((await call(service.client.getSafety({ accountId }))).checkIn?.alertedAt).toBeDefined();

    // Too late to cancel quietly: only checking in closes it.
    await call(service.client.cancelCheckIn({ accountId }));
    expect((await call(service.client.getSafety({ accountId }))).checkIn).toBeDefined();

    await call(service.client.checkInSafe({ accountId }));
    expect(service.email.sent.at(-1)?.subject).toBe('Safety check-in: Sam is safe');
    expect((await call(service.client.getSafety({ accountId }))).checkIn).toBeUndefined();
    await call(service.client.checkInSafe({ accountId }));
    expect(sentTo()).toBe(before + 2);
  });

  it('sends nothing when the member checks in on time', async () => {
    const accountId = await memberWithContact();
    await call(service.client.startCheckIn({ accountId, dueAt: at(HOUR) }));
    const before = sentTo();
    await call(service.client.checkInSafe({ accountId }));
    clock += 2 * HOUR;
    await service.alertDue();
    expect(sentTo()).toBe(before);
  });

  it('alerts no one once the contact is removed', async () => {
    const accountId = await memberWithContact();
    await call(service.client.startCheckIn({ accountId, dueAt: at(HOUR) }));
    await call(service.client.removeTrustedContact({ accountId }));
    const before = sentTo();
    clock += 2 * HOUR;
    await service.alertDue();
    expect(sentTo()).toBe(before);
    expect((await call(service.client.getSafety({ accountId }))).checkIn).toBeUndefined();
  });

  it('erases check-ins with the account', async () => {
    const accountId = await memberWithContact();
    await call(service.client.startCheckIn({ accountId, dueAt: at(HOUR) }));
    await service.bus.publish(
      'account.erasure_requested',
      accountId,
      createEvent('account.erasure_requested', 'identity', {
        accountId,
        requestedAt: new Date().toISOString(),
      }),
    );
    for (let i = 0; i < 50; i += 1) {
      if (!(await call(service.client.getSafety({ accountId }))).checkIn) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect((await call(service.client.getSafety({ accountId }))).checkIn).toBeUndefined();
  });
});
