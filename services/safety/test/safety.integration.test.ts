import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INVITATION_TTL_MS, INVITATIONS_PER_DAY } from '../src/contact-store.js';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

const waitFor = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 50; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('condition not met');
};
const codeOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => status.OK,
    (err: unknown) => (err as { code?: number }).code,
  );
const contact = (accountId: string, email = 'lerato@example.test') => ({
  accountId,
  contactName: 'Lerato',
  contactEmail: email,
  memberName: 'Sam',
});

describe('safety service: trusted contacts', () => {
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;
  let clock = Date.now();

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, { now: () => new Date(clock) });
  });
  afterAll(async () => {
    await service.stop();
    await db.stop();
  });

  it('invites a contact, who agrees through the link once', async () => {
    const accountId = randomUUID();
    const set = await call(
      service.client.setTrustedContact(contact(accountId, ' Lerato@Example.TEST ')),
    );
    expect(set.contact).toEqual({ name: 'Lerato', emailHint: 'l***@example.test' });

    const invitation = service.email.sent.at(-1);
    expect(invitation?.to).toBe('lerato@example.test');
    expect(invitation?.subject).toBe('Safety check-in: Sam would like you as their safety contact');
    expect(invitation?.text).toMatch(/^http:\/\/localhost:3000\/safety\/confirm#[\w-]{43}$/m);

    const before = await call(service.client.getSafety({ accountId }));
    expect(before.contact?.confirmedAt).toBeUndefined();

    const token = service.lastToken();
    expect(await call(service.client.confirmTrustedContact({ token }))).toEqual({
      memberName: 'Sam',
    });
    const after = await call(service.client.getSafety({ accountId }));
    expect(after.contact?.confirmedAt).toBeDefined();
    expect(await codeOf(call(service.client.confirmTrustedContact({ token })))).toBe(
      status.NOT_FOUND,
    );
  });

  it('refuses an expired link, and a new contact starts unconfirmed', async () => {
    const accountId = randomUUID();
    await call(service.client.setTrustedContact(contact(accountId)));
    const first = service.lastToken();
    clock += INVITATION_TTL_MS + 1;
    expect(await codeOf(call(service.client.confirmTrustedContact({ token: first })))).toBe(
      status.NOT_FOUND,
    );

    await call(service.client.setTrustedContact(contact(accountId, 'other@example.test')));
    await call(service.client.confirmTrustedContact({ token: service.lastToken() }));
    await call(service.client.setTrustedContact(contact(accountId, 'third@example.test')));
    const replaced = await call(service.client.getSafety({ accountId }));
    expect(replaced.contact).toEqual({ name: 'Lerato', emailHint: 't***@example.test' });
  });

  it(`sends at most ${String(INVITATIONS_PER_DAY)} invitations a day`, async () => {
    const accountId = randomUUID();
    for (let i = 0; i < INVITATIONS_PER_DAY; i += 1)
      await call(service.client.setTrustedContact(contact(accountId)));
    const sent = service.email.sent.length;
    expect(await codeOf(call(service.client.setTrustedContact(contact(accountId))))).toBe(
      status.RESOURCE_EXHAUSTED,
    );
    expect(service.email.sent.length).toBe(sent);
    clock += 24 * 60 * 60 * 1000 + 1;
    expect(await codeOf(call(service.client.setTrustedContact(contact(accountId))))).toBe(
      status.OK,
    );
  });

  it('refuses bad input before sending anything', async () => {
    const accountId = randomUUID();
    const sent = service.email.sent.length;
    for (const bad of [
      { ...contact(accountId), contactEmail: 'not-an-email' },
      { ...contact(accountId), contactName: '' },
      { ...contact(accountId), memberName: '<a href=x>Sam</a>' },
      { ...contact(accountId), contactName: 'x'.repeat(61) },
      { ...contact(accountId), accountId: 'nope' },
    ]) {
      expect(await codeOf(call(service.client.setTrustedContact(bad)))).toBe(
        status.INVALID_ARGUMENT,
      );
    }
    expect(await codeOf(call(service.client.confirmTrustedContact({ token: 'short' })))).toBe(
      status.NOT_FOUND,
    );
    expect(service.email.sent.length).toBe(sent);
  });

  it('removes a contact, and erases everything when the account is deleted', async () => {
    const removed = randomUUID();
    await call(service.client.setTrustedContact(contact(removed)));
    await call(service.client.removeTrustedContact({ accountId: removed }));
    await call(service.client.removeTrustedContact({ accountId: removed }));
    expect((await call(service.client.getSafety({ accountId: removed }))).contact).toBeUndefined();

    const erased = randomUUID();
    await call(service.client.setTrustedContact(contact(erased)));
    await service.bus.publish(
      'account.erasure_requested',
      erased,
      createEvent('account.erasure_requested', 'identity', {
        accountId: erased,
        requestedAt: new Date().toISOString(),
      }),
    );
    await waitFor(async () => {
      const { rows } = await db.pool.query(
        `select (select count(*) from safety.trusted_contacts where account_id = $1)
              + (select count(*) from safety.invitations where account_id = $1) as n`,
        [erased],
      );
      return Number((rows[0] as { n: string }).n) === 0;
    });
    await waitFor(() =>
      service.bus.published.some(
        (p) =>
          p.topic === 'account.erasure_confirmed' &&
          (p.event as { data: { accountId: string; service: string } }).data.service === 'safety' &&
          (p.event as { data: { accountId: string } }).data.accountId === erased,
      ),
    );
  });
});
