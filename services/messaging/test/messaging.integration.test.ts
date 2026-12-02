import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { EnvelopeKind } from '@chronos/contracts/messaging';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runMigrations } from '../src/db/migrate.js';
import { MessagingStore } from '../src/messaging/messaging-store.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { deviceKeys, member, oneTimeKeys, signedKey } from './support/keys.js';
import { grpcError, startService } from './support/service.js';

let db: TestDatabase;
let service: Awaited<ReturnType<typeof startService>>;
let now = new Date('2026-11-29T10:00:00.000Z');

beforeAll(async () => {
  db = await startTestDatabase();
  await runMigrations(db.url);
  service = await startService(db.url, { now: () => now });
});

afterAll(async () => {
  await service.stop();
  await db.stop();
});

beforeEach(() => {
  service.relationships.down = false;
  now = new Date(now.getTime() + 1_000);
});

const PRE_KEY = EnvelopeKind.ENVELOPE_KIND_PRE_KEY;
const MESSAGE = EnvelopeKind.ENVELOPE_KIND_MESSAGE;
const bytes = (text: string) => Buffer.from(text, 'utf8');

const publish = (accountId: string, keys = deviceKeys(), extra: object = {}) =>
  call(
    service.client.publishKeys({
      accountId,
      ...keys,
      fallbackKey: signedKey(),
      oneTimeKeys: oneTimeKeys(2),
      ...extra,
    }),
  );
const claim = (accountId: string, otherAccountId: string) =>
  call(service.client.claimKeyBundle({ accountId, otherAccountId }));
const list = (accountId: string, deviceId: string, pageSize = 0, pageToken = '') =>
  call(service.client.listEnvelopes({ accountId, deviceId, pageSize, pageToken }));

/** Two matched members with devices. */
async function pair() {
  const [a, b] = [member(), member()];
  const matchId = randomUUID();
  service.relationships.match(a, b, matchId);
  const [da, dbDevice] = [await publish(a), await publish(b)];
  const send = (from: 'a' | 'b', text: string, extra: object = {}) =>
    call(
      service.client.sendEnvelope({
        senderAccountId: from === 'a' ? a : b,
        senderDeviceId: from === 'a' ? da.deviceId : dbDevice.deviceId,
        recipientAccountId: from === 'a' ? b : a,
        recipientDeviceId: from === 'a' ? dbDevice.deviceId : da.deviceId,
        kind: MESSAGE,
        ciphertext: bytes(text),
        clientMessageId: randomUUID(),
        ...extra,
      }),
    );
  return { a, b, matchId, aDevice: da.deviceId, bDevice: dbDevice.deviceId, send };
}

const count = async (table: string, where = 'true', params: unknown[] = []) =>
  Number(
    (
      await db.pool.query<{ n: string }>(
        `select count(*) n from messaging.${table} where ${where}`,
        params,
      )
    ).rows[0]?.n,
  );

describe('publishing keys', () => {
  it('creates a device, needs a fallback key the first time, and tops up the pool', async () => {
    const a = member();
    const keys = deviceKeys();
    expect(
      (await grpcError(call(service.client.publishKeys({ accountId: a, ...keys }))))?.code,
    ).toBe(status.INVALID_ARGUMENT);

    const first = await publish(a, keys);
    expect(first).toMatchObject({ oneTimeKeyCount: 2, deviceReplaced: true });
    const again = await call(
      service.client.publishKeys({ accountId: a, ...keys, oneTimeKeys: oneTimeKeys(3) }),
    );
    expect(again).toEqual({ deviceId: first.deviceId, oneTimeKeyCount: 5, deviceReplaced: false });
  });

  it('never holds more than 100 one-time keys, and rejects malformed keys', async () => {
    const a = member();
    const keys = deviceKeys();
    await publish(a, keys, { oneTimeKeys: oneTimeKeys(99) });
    const over = call(
      service.client.publishKeys({ accountId: a, ...keys, oneTimeKeys: oneTimeKeys(2) }),
    );
    expect((await grpcError(over))?.code).toBe(status.INVALID_ARGUMENT);
    expect(
      await count(
        'one_time_keys',
        'device_id = (select id from messaging.devices where account_id = $1)',
        [a],
      ),
    ).toBe(99);

    for (const bad of [
      { identityKey: 'not-base64!' },
      { signingKey: 'x'.repeat(44) },
      { fallbackKey: { ...signedKey(), signature: 'short' } },
      { oneTimeKeys: [signedKey(), { ...signedKey(), keyId: '' }] },
    ]) {
      const attempt = call(
        service.client.publishKeys({
          accountId: member(),
          ...deviceKeys(),
          fallbackKey: signedKey(),
          ...bad,
        }),
      );
      expect((await grpcError(attempt))?.code, JSON.stringify(Object.keys(bad))).toBe(
        status.INVALID_ARGUMENT,
      );
    }
  });

  it('replaces the device on a new identity key, deleting its keys and waiting envelopes', async () => {
    const { b, bDevice, send } = await pair();
    await send('a', 'for the old device');
    const replaced = await publish(b);
    expect(replaced.deviceReplaced).toBe(true);
    expect(replaced.deviceId).not.toBe(bDevice);
    expect(await count('envelopes', 'recipient_device_id = $1', [bDevice])).toBe(0);
    expect(await count('one_time_keys', 'device_id = $1', [bDevice])).toBe(0);
    expect((await grpcError(list(b, bDevice)))?.code).toBe(status.FAILED_PRECONDITION);
  });
});

describe('claiming keys', () => {
  it('hands out each one-time key once, then the fallback key', async () => {
    const { a, b } = await pair();
    const [x, y] = await Promise.all([claim(a, b), claim(a, b)]);
    expect(x.oneTimeKey?.keyId).toBeDefined();
    expect(y.oneTimeKey?.keyId).toBeDefined();
    expect(x.oneTimeKey?.keyId).not.toBe(y.oneTimeKey?.keyId);
    const third = await claim(a, b);
    expect(third.oneTimeKey ?? null).toBeNull();
    expect(third.fallbackKey?.signature).toHaveLength(86);
    expect(third.fallbackKey?.publicKey).toHaveLength(43);
  });

  it('only between an active, unblocked match with a device, and never when matching is down', async () => {
    const { a, b } = await pair();
    const stranger = member();
    await publish(stranger);
    expect((await grpcError(claim(a, stranger)))?.code).toBe(status.NOT_FOUND);

    const noDevice = member();
    service.relationships.match(a, noDevice, randomUUID());
    expect((await grpcError(claim(a, noDevice)))?.code).toBe(status.NOT_FOUND);

    service.relationships.down = true;
    expect((await grpcError(claim(a, b)))?.code).toBe(status.UNAVAILABLE);
    service.relationships.down = false;

    service.relationships.block(b, a);
    const blocked = await grpcError(claim(a, b));
    const unmatched = await grpcError(claim(a, stranger));
    // The same answer either way: never says whether someone blocked you.
    expect(blocked).toMatchObject({ code: status.NOT_FOUND });
    expect(blocked?.details).toBe(unmatched?.details);
  });
});

describe('sending and receiving', () => {
  it('delivers oldest first, nudges the recipient only, and deletes on ack', async () => {
    const { a, b, bDevice, aDevice, matchId, send } = await pair();
    const before = service.nudges.sent.length;
    const first = await send('a', 'one', { kind: PRE_KEY });
    now = new Date(now.getTime() + 1_000);
    await send('a', 'two');
    expect(service.nudges.sent.slice(before)).toEqual([b, b]);

    const inbox = await list(b, bDevice);
    expect(inbox.envelopes?.map((e) => [e.kind, e.ciphertext.toString('utf8')])).toEqual([
      [PRE_KEY, 'one'],
      [MESSAGE, 'two'],
    ]);
    expect(inbox.envelopes?.[0]).toMatchObject({
      envelopeId: first.envelopeId,
      matchId,
      senderDeviceId: aDevice,
    });
    expect(inbox.nextPageToken).toBe('');

    const ids = inbox.envelopes?.map((e) => e.envelopeId) ?? [];
    // The sender can't ack the recipient's envelopes.
    expect(
      await call(
        service.client.ackEnvelopes({ accountId: a, deviceId: aDevice, envelopeIds: ids }),
      ),
    ).toEqual({ deleted: 0 });
    expect(
      await call(
        service.client.ackEnvelopes({ accountId: b, deviceId: bDevice, envelopeIds: ids }),
      ),
    ).toEqual({ deleted: 2 });
    expect((await list(b, bDevice)).envelopes ?? []).toEqual([]);
  });

  it('pages through envelopes with a token', async () => {
    const { b, bDevice, send } = await pair();
    for (const n of [1, 2, 3]) {
      now = new Date(now.getTime() + 1_000);
      await send('a', `m${String(n)}`);
    }
    const page1 = await list(b, bDevice, 2);
    expect(page1.envelopes?.map((e) => e.ciphertext.toString())).toEqual(['m1', 'm2']);
    const page2 = await list(b, bDevice, 2, page1.nextPageToken);
    expect(page2.envelopes?.map((e) => e.ciphertext.toString())).toEqual(['m3']);
    expect(page2.nextPageToken).toBe('');
    expect((await grpcError(list(b, bDevice, 2, 'not-a-token')))?.code).toBe(
      status.INVALID_ARGUMENT,
    );
  });

  it('returns the first envelope again for a repeated client message id, without a second nudge', async () => {
    const { send } = await pair();
    const clientMessageId = randomUUID();
    const first = await send('a', 'once', { clientMessageId });
    const before = service.nudges.sent.length;
    const again = await send('a', 'once', { clientMessageId });
    expect(again.envelopeId).toBe(first.envelopeId);
    expect(service.nudges.sent.length).toBe(before);
  });

  it('refuses stale devices, oversized or empty ciphertext, and members who are not matched', async () => {
    const { a, b, aDevice, send } = await pair();
    expect((await grpcError(send('a', 'x', { recipientDeviceId: randomUUID() })))?.code).toBe(
      status.FAILED_PRECONDITION,
    );
    expect((await grpcError(send('a', 'x', { senderDeviceId: randomUUID() })))?.code).toBe(
      status.FAILED_PRECONDITION,
    );
    expect(
      (await grpcError(send('a', '', { ciphertext: Buffer.alloc(64 * 1024 + 1) })))?.code,
    ).toBe(status.INVALID_ARGUMENT);
    expect((await grpcError(send('a', '', { ciphertext: Buffer.alloc(0) })))?.code).toBe(
      status.INVALID_ARGUMENT,
    );
    expect((await grpcError(send('a', 'x', { kind: 0 })))?.code).toBe(status.INVALID_ARGUMENT);
    expect(await send('a', '', { ciphertext: Buffer.alloc(64 * 1024, 1) })).toHaveProperty(
      'envelopeId',
    );

    service.relationships.unmatch(a, b);
    expect((await grpcError(send('a', 'after unmatch')))?.code).toBe(status.NOT_FOUND);
    service.relationships.down = true;
    expect((await grpcError(send('b', 'matching down')))?.code).toBe(status.UNAVAILABLE);
    expect(aDevice).toBeDefined();
  });

  it('leaves out and deletes envelopes from someone the recipient can no longer hear from', async () => {
    const { a, b, bDevice, send } = await pair();
    await send('a', 'before the block');
    service.relationships.block(b, a);
    expect((await list(b, bDevice)).envelopes ?? []).toEqual([]);
    expect(await count('envelopes', 'recipient_device_id = $1', [bDevice])).toBe(0);

    // Matching down: nothing is delivered, nothing is assumed.
    const other = await pair();
    await other.send('a', 'held');
    service.relationships.down = true;
    expect((await grpcError(list(other.b, other.bDevice)))?.code).toBe(status.UNAVAILABLE);
    expect(a).toBeDefined();
  });

  it('deletes envelopes 30 days after sending, delivered or not', async () => {
    const { b, bDevice, send } = await pair();
    await send('a', 'old');
    now = new Date(now.getTime() + 30 * 86_400_000 + 1_000);
    expect((await list(b, bDevice)).envelopes ?? []).toEqual([]);
    expect(await new MessagingStore(drizzle(db.pool), () => now).expire()).toBeGreaterThanOrEqual(
      1,
    );
    expect(await count('envelopes', 'recipient_device_id = $1', [bDevice])).toBe(0);
  });
});

describe('events (ADR-0029 f)', () => {
  it('deletes undelivered envelopes when the match ends', async () => {
    const { a, b, matchId, bDevice, send } = await pair();
    await send('a', 'unread');
    await service.bus.publish(
      'match.ended',
      matchId,
      createEvent('match.ended', 'matching', {
        matchId,
        accountIds: [a, b].sort() as [string, string],
      }),
    );
    await service.bus.drain();
    expect(await count('envelopes', 'recipient_device_id = $1', [bDevice])).toBe(0);
  });

  it('deletes undelivered envelopes both ways on a block', async () => {
    const { a, b, send } = await pair();
    await send('a', 'to b');
    await send('b', 'to a');
    await service.bus.publish(
      'block.created',
      a,
      createEvent('block.created', 'matching', { blockerId: b, blockedId: a }),
    );
    await service.bus.drain();
    expect(await count('envelopes', 'sender_account_id = any($1)', [[a, b]])).toBe(0);
  });

  it('erases the device, keys and every envelope sent or received, then confirms', async () => {
    const { a, b, aDevice, send } = await pair();
    await send('a', 'sent by a');
    await send('b', 'sent to a');
    await service.bus.publish(
      'account.erasure_requested',
      a,
      createEvent('account.erasure_requested', 'identity', {
        accountId: a,
        requestedAt: now.toISOString(),
      }),
    );
    await service.bus.drain();
    expect(await count('devices', 'account_id = $1', [a])).toBe(0);
    expect(await count('one_time_keys', 'device_id = $1', [aDevice])).toBe(0);
    expect(
      await count('envelopes', 'sender_account_id = $1 or recipient_account_id = $1', [a]),
    ).toBe(0);
    expect(await count('devices', 'account_id = $1', [b])).toBe(1);
    const { rows } = await db.pool.query<{ topic: string; payload: { data: unknown } }>(
      `select topic, payload from messaging.outbox where payload::text like $1`,
      [`%${a}%`],
    );
    expect(rows.map((r) => [r.topic, r.payload.data])).toEqual([
      ['account.erasure_confirmed', { accountId: a, service: 'messaging' }],
    ]);
  });
});
