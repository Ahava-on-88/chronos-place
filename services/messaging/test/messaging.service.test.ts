import { createLogger } from '@chronos/logger';
import { describe, expect, it } from 'vitest';
import type { MessagingStore, StoredEnvelope } from '../src/messaging/messaging-store.js';
import { MessagingService, Refused } from '../src/messaging/messaging.service.js';
import { FakeRelationships, RecordingNudges } from './support/service.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const DEVICE = '00000000-0000-4000-8000-0000000000d1';
const MATCH_AB = '00000000-0000-4000-8000-0000000000ab';
const MATCH_CB = '00000000-0000-4000-8000-0000000000cb';
const logger = createLogger({ service: 'messaging-test', level: 'fatal' });

const envelope = (id: string, sender: string, matchId: string): StoredEnvelope => ({
  id,
  senderAccountId: sender,
  senderDeviceId: DEVICE,
  matchId,
  kind: 'message',
  ciphertext: Buffer.from('x'),
  sentAt: new Date('2026-11-29T10:00:00.000Z'),
});

/** Only what MessagingService calls, recording what it was asked to do. */
function fakeStore(inbox: StoredEnvelope[], sendCreated = true) {
  const dropped: string[] = [];
  const store = {
    device: (accountId: string) =>
      Promise.resolve({ id: DEVICE, identityKey: accountId, signingKey: accountId }),
    inbox: (_device: string, limit: number) => Promise.resolve(inbox.slice(0, limit)),
    drop: (ids: readonly string[]) => {
      dropped.push(...ids);
      return Promise.resolve(ids.length);
    },
    send: () => Promise.resolve({ id: 'e1', sentAt: new Date(), created: sendCreated }),
  } as unknown as MessagingStore;
  return { store, dropped };
}

const setup = (inbox: StoredEnvelope[] = [], sendCreated = true) => {
  const relationships = new FakeRelationships();
  const nudges = new RecordingNudges();
  const { store, dropped } = fakeStore(inbox, sendCreated);
  const service = new MessagingService({ store, relationships, nudges, logger });
  return { service, relationships, nudges, dropped };
};

const reason = async (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (err: unknown) => (err instanceof Refused ? err.reason : err),
  );

describe('MessagingService', () => {
  it('keeps envelopes from active matches only, dropping the rest, and asks once per sender', async () => {
    const { service, relationships, dropped } = setup([
      envelope('1', A, MATCH_AB),
      envelope('2', C, MATCH_CB),
      envelope('3', A, MATCH_AB),
      // From A, but sent in an earlier match that has since ended.
      envelope('4', A, '00000000-0000-4000-8000-0000000000ee'),
    ]);
    relationships.match(A, B, MATCH_AB);
    relationships.block(C, B);
    const page = await service.list(B, DEVICE, 10);
    expect(page.envelopes.map((e) => e.id)).toEqual(['1', '3']);
    expect(dropped).toEqual(['2', '4']);
    expect(relationships.calls).toBe(2);
  });

  it('reports whether more pages follow, from the rows read', async () => {
    const { service, relationships } = setup([
      envelope('1', A, MATCH_AB),
      envelope('2', A, MATCH_AB),
    ]);
    relationships.match(A, B, MATCH_AB);
    const page = await service.list(B, DEVICE, 1);
    expect(page).toMatchObject({ more: true, last: { id: '1' } });
  });

  it('refuses rather than allows when matching is down', async () => {
    const { service, relationships } = setup([envelope('1', A, MATCH_AB)]);
    relationships.match(A, B, MATCH_AB);
    relationships.down = true;
    expect(await reason(service.list(B, DEVICE, 10))).toBe('unavailable');
    expect(await reason(service.claimBundle(A, B))).toBe('unavailable');
  });

  it('refuses a device that is not the current one', async () => {
    const { service } = setup();
    expect(await reason(service.list(B, '00000000-0000-4000-8000-0000000000d2', 10))).toBe(
      'device_changed',
    );
  });

  it('nudges the recipient for a new envelope, not for a repeat', async () => {
    const send = {
      senderAccountId: A,
      senderDeviceId: DEVICE,
      recipientAccountId: B,
      recipientDeviceId: DEVICE,
      kind: 'message' as const,
      ciphertext: Buffer.from('x'),
      clientMessageId: '00000000-0000-4000-8000-000000000c01',
    };
    const fresh = setup();
    fresh.relationships.match(A, B, MATCH_AB);
    await fresh.service.send(send);
    expect(fresh.nudges.sent).toEqual([B]);

    const repeat = setup([], false);
    repeat.relationships.match(A, B, MATCH_AB);
    await repeat.service.send(send);
    expect(repeat.nudges.sent).toEqual([]);
  });

  it('refuses to send outside an active match', async () => {
    const { service } = setup();
    expect(
      await reason(
        service.send({
          senderAccountId: A,
          senderDeviceId: DEVICE,
          recipientAccountId: B,
          recipientDeviceId: DEVICE,
          kind: 'message',
          ciphertext: Buffer.from('x'),
          clientMessageId: '00000000-0000-4000-8000-000000000c02',
        }),
      ),
    ).toBe('not_found');
  });
});
