import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { AttachmentKind } from '@chronos/contracts/messaging';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '@chronos/logger';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runMigrations } from '../src/db/migrate.js';
import { Attachments } from '../src/messaging/attachments.js';
import { InMemoryMediaStorage } from '../src/messaging/media-storage.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

let db: TestDatabase;
let service: Awaited<ReturnType<typeof startService>>;
let now = new Date('2026-12-01T10:00:00.000Z');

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
});

const PHOTO = AttachmentKind.ATTACHMENT_KIND_PHOTO;
const VOICE = AttachmentKind.ATTACHMENT_KIND_VOICE;
const code = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (e: unknown) => (e as { code?: number }).code,
  );

function pair() {
  const [a, b] = [randomUUID(), randomUUID()];
  const matchId = randomUUID();
  service.relationships.match(a, b, matchId);
  return { a, b, matchId };
}

/** Uploads a file the way a browser would: reserve, then "PUT" the ciphertext. */
async function upload(a: string, b: string, kind = PHOTO, byteLength = 1_000) {
  const created = await call(
    service.client.createAttachmentUpload({ accountId: a, otherAccountId: b, kind, byteLength }),
  );
  const key = /chat-media\/([^?]+)/.exec(created.uploadUrl)?.[1] ?? '';
  service.media.objects.set(key, byteLength);
  return { ...created, key };
}
const link = (accountId: string, attachmentId: string) =>
  call(service.client.getAttachmentLink({ accountId, attachmentId }));
const rows = async (where: string, params: unknown[]) =>
  Number(
    (
      await db.pool.query<{ n: string }>(
        `select count(*) n from messaging.attachments where ${where}`,
        params,
      )
    ).rows[0]?.n,
  );

describe('chat attachments (ADR-0032)', () => {
  it('signs an upload for an exact length, and links for both members only', async () => {
    const { a, b } = pair();
    const file = await upload(a, b);
    expect(file.uploadUrl).toContain('length=1000');
    expect(file.uploadUrl).not.toMatch(/photo|image|jpeg/i);
    for (const who of [a, b])
      expect((await link(who, file.attachmentId)).downloadUrl).toContain(file.key);
    expect(await code(link(randomUUID(), file.attachmentId))).toBe(status.NOT_FOUND);
  });

  it('refuses files over their limit, and anyone who is not an active match', async () => {
    const { a, b } = pair();
    const too = (kind: number, byteLength: number) =>
      code(
        call(
          service.client.createAttachmentUpload({
            accountId: a,
            otherAccountId: b,
            kind,
            byteLength,
          }),
        ),
      );
    expect(await too(PHOTO, 10 * 1024 * 1024 + 1025)).toBe(status.INVALID_ARGUMENT);
    expect(await too(VOICE, 4 * 1024 * 1024 + 1)).toBe(status.INVALID_ARGUMENT);
    expect(await too(PHOTO, 0)).toBe(status.INVALID_ARGUMENT);
    expect(await too(0, 10)).toBe(status.INVALID_ARGUMENT);
    expect(await too(PHOTO, 10 * 1024 * 1024 + 1024)).toBeUndefined();
    expect(
      await code(
        call(
          service.client.createAttachmentUpload({
            accountId: a,
            otherAccountId: randomUUID(),
            kind: PHOTO,
            byteLength: 10,
          }),
        ),
      ),
    ).toBe(status.NOT_FOUND);
    service.relationships.down = true;
    expect(await too(PHOTO, 10)).toBe(status.UNAVAILABLE);
  });

  it('gives no link before the upload arrives, after a block, or once expired', async () => {
    const { a, b } = pair();
    const reserved = await call(
      service.client.createAttachmentUpload({
        accountId: a,
        otherAccountId: b,
        kind: VOICE,
        byteLength: 500,
      }),
    );
    expect(await code(link(b, reserved.attachmentId))).toBe(status.NOT_FOUND);

    const file = await upload(a, b);
    service.relationships.block(b, a);
    expect(await code(link(b, file.attachmentId))).toBe(status.NOT_FOUND);

    const other = pair();
    const old = await upload(other.a, other.b);
    now = new Date(now.getTime() + 30 * 86_400_000 + 1_000);
    expect(await code(link(other.b, old.attachmentId))).toBe(status.NOT_FOUND);
    now = new Date('2026-12-01T10:00:00.000Z');
  });

  it('deletes files and rows when the match ends, on a block, and on erasure', async () => {
    const ended = pair();
    const f1 = await upload(ended.a, ended.b);
    await service.bus.publish(
      'match.ended',
      ended.matchId,
      createEvent('match.ended', 'matching', {
        matchId: ended.matchId,
        accountIds: [ended.a, ended.b].sort() as [string, string],
      }),
    );

    const blocked = pair();
    const f2 = await upload(blocked.b, blocked.a);
    await service.bus.publish(
      'block.created',
      blocked.a,
      createEvent('block.created', 'matching', { blockerId: blocked.a, blockedId: blocked.b }),
    );

    const erased = pair();
    const f3 = await upload(erased.b, erased.a);
    await service.bus.publish(
      'account.erasure_requested',
      erased.a,
      createEvent('account.erasure_requested', 'identity', {
        accountId: erased.a,
        requestedAt: now.toISOString(),
      }),
    );
    await service.bus.drain();

    for (const f of [f1, f2, f3]) {
      expect(service.media.objects.has(f.key)).toBe(false);
      expect(await rows('id = $1', [f.attachmentId])).toBe(0);
    }
  });

  it('deletes every file of an ended match or a block, past one batch', async () => {
    const storage = new InMemoryMediaStorage();
    const small = new Attachments({
      db: drizzle(db.pool),
      storage,
      relationships: service.relationships,
      logger: createLogger({ service: 'test', level: 'fatal' }),
      now: () => now,
      batchSize: 2,
    });
    const ended = pair();
    const blocked = pair();
    for (let i = 0; i < 5; i += 1) {
      await small.createUpload({
        accountId: ended.a,
        otherAccountId: ended.b,
        kind: 'photo',
        byteLength: 10,
      });
      await small.createUpload({
        accountId: blocked.b,
        otherAccountId: blocked.a,
        kind: 'voice',
        byteLength: 10,
      });
    }
    expect(await small.deleteMatch(ended.matchId)).toBe(5);
    expect(await small.deletePair(blocked.a, blocked.b)).toBe(5);
    expect(await rows('match_id = any($1)', [[ended.matchId, blocked.matchId]])).toBe(0);
  });
});
