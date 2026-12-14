import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { ordered } from '../src/matching/matching-store.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { grpcError, startService, type MatchingClient } from './support/service.js';

let db: TestDatabase;
let client: MatchingClient;
let stop: () => Promise<void>;
let bus: Awaited<ReturnType<typeof startService>>['bus'];

beforeAll(async () => {
  db = await startTestDatabase();
  await runMigrations(db.url);
  ({ client, stop, bus } = await startService(db.url));
  // Starting Postgres in a container can take longer than Vitest's 10 s hook default in CI.
}, 120_000);

afterAll(async () => {
  await stop();
  await db.stop();
});

const like = (fromAccountId: string, toAccountId: string) =>
  call(client.like({ fromAccountId, toAccountId }));
const block = (blockerAccountId: string, blockedAccountId: string) =>
  call(client.block({ blockerAccountId, blockedAccountId }));
const relationship = (accountId: string, otherAccountId: string) =>
  call(client.getRelationship({ accountId, otherAccountId }));
const visible = async (viewerAccountId: string, candidateAccountIds: string[]) =>
  (await call(client.filterVisible({ viewerAccountId, candidateAccountIds }))).visibleAccountIds ??
  [];
const matchesOf = async (accountId: string) =>
  (await call(client.listMatches({ accountId }))).matches ?? [];
const NO_MATCH = { matched: false, matchId: '' };

/** Events written for these members, oldest first. */
async function events(...accountIds: string[]): Promise<string[]> {
  const { rows } = await db.pool.query<{ topic: string }>(
    `select topic from matching.outbox
      where payload::text like any ($1) order by created_at, topic`,
    [accountIds.map((id) => `%${id}%`)],
  );
  return rows.map((r) => r.topic);
}

describe('likes and matches', () => {
  it('matches on a like back, once, and says so to both', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    expect(await like(a, b)).toEqual(NO_MATCH);
    const matched = await like(b, a);
    expect(matched.matched).toBe(true);
    expect(await like(a, b)).toEqual(matched);
    expect((await matchesOf(a)).map((m) => [m.matchId, m.otherAccountId])).toEqual([
      [matched.matchId, b],
    ]);
    expect(await events(a, b)).toEqual(['match.created']);
    const { rows } = await db.pool.query<{ payload: { data: { accountIds: string[] } } }>(
      `select payload from matching.outbox where topic = 'match.created' and payload::text like $1`,
      [`%${a}%`],
    );
    expect(rows[0]?.payload.data.accountIds).toEqual(ordered(a, b));
  });

  it('creates one match when both like at the same moment', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const results = await Promise.all([like(a, b), like(b, a), like(a, b), like(b, a)]);
    expect(new Set(results.filter((r) => r.matched).map((r) => r.matchId)).size).toBe(1);
    expect(await events(a, b)).toEqual(['match.created']);
  });

  it('does not match after a pass', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await call(client.pass({ fromAccountId: a, toAccountId: b }));
    expect(await like(b, a)).toEqual(NO_MATCH);
  });

  it('refuses liking yourself and bad ids', async () => {
    const a = randomUUID();
    expect(await grpcError(like(a, a))).toBe(status.INVALID_ARGUMENT);
    expect(await grpcError(like(a, 'nope'))).toBe(status.INVALID_ARGUMENT);
  });

  it('pages matches newest first', async () => {
    const me = randomUUID();
    const others = Array.from({ length: 3 }, () => randomUUID());
    for (const other of others) {
      await like(me, other);
      await like(other, me);
    }
    const first = await call(client.listMatches({ accountId: me, pageSize: 2 }));
    const second = await call(
      client.listMatches({ accountId: me, pageSize: 2, pageToken: first.nextPageToken }),
    );
    expect(
      [...(first.matches ?? []), ...(second.matches ?? [])].map((m) => m.otherAccountId),
    ).toEqual([...others].reverse());
    expect(second.nextPageToken).toBe('');
    // Each match's cursor continues after it.
    const fromFirst = await call(
      client.listMatches({ accountId: me, pageToken: first.matches?.[0]?.cursor ?? 'x' }),
    );
    expect(fromFirst.matches?.map((m) => m.otherAccountId)).toEqual([others[1], others[0]]);
  });

  it('names who a match is with, only for a member of an active match', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await like(a, b);
    const { matchId } = await like(b, a);
    expect((await call(client.getMatch({ accountId: a, matchId }))).match?.otherAccountId).toBe(b);
    expect((await call(client.getMatch({ accountId: b, matchId }))).match?.otherAccountId).toBe(a);
    const stranger = call(client.getMatch({ accountId: randomUUID(), matchId }));
    expect(await grpcError(stranger)).toBe(status.NOT_FOUND);
    await call(client.unmatch({ accountId: a, matchId }));
    expect(await grpcError(call(client.getMatch({ accountId: a, matchId })))).toBe(
      status.NOT_FOUND,
    );
  });
});

describe('unmatch (final, approved)', () => {
  it('ends the match for both, and the pair never matches again', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await like(a, b);
    const { matchId } = await like(b, a);
    await call(client.unmatch({ accountId: b, matchId }));
    await call(client.unmatch({ accountId: b, matchId })); // idempotent
    expect(await matchesOf(a)).toEqual([]);
    expect(await relationship(a, b)).toEqual({ blocked: false, activeMatchId: '' });
    expect(await like(a, b)).toEqual(NO_MATCH);
    expect(await like(b, a)).toEqual(NO_MATCH);
    expect(await events(a, b)).toEqual(['match.created', 'match.ended']);
  });

  it('refuses a match that is not yours', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await like(a, b);
    const { matchId } = await like(b, a);
    expect(await grpcError(call(client.unmatch({ accountId: randomUUID(), matchId })))).toBe(
      status.NOT_FOUND,
    );
  });
});

describe('blocks (M3.1 AC: hidden from each other everywhere)', () => {
  it('ends the match, clears likes, and hides both from each other', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await like(a, b);
    await like(b, a);
    await block(b, a);
    await block(b, a); // idempotent

    expect(await relationship(a, b)).toEqual({ blocked: true, activeMatchId: '' });
    expect(await relationship(b, a)).toEqual({ blocked: true, activeMatchId: '' });
    expect(await visible(a, [b, c])).toEqual([c]);
    expect(await visible(b, [a, c])).toEqual([c]);
    expect(await matchesOf(a)).toEqual([]);
    // block.created and match.ended share the block's transaction, so they sort by topic.
    expect(await events(a, b)).toEqual(['match.created', 'block.created', 'match.ended']);
    const { rows } = await db.pool.query(
      'select 1 from matching.likes where (from_id = $1 and to_id = $2) or (from_id = $2 and to_id = $1)',
      [a, b],
    );
    expect(rows).toEqual([]);
    // Either side liking does nothing, and leaves nothing behind.
    expect(await like(a, b)).toEqual(NO_MATCH);
    expect(await like(b, a)).toEqual(NO_MATCH);
    const { rows: after } = await db.pool.query('select 1 from matching.likes where from_id = $1', [
      a,
    ]);
    expect(after).toEqual([]);
  });

  it('can be undone by the blocker, restoring nothing', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await like(a, b);
    await like(b, a);
    await block(a, b);
    expect(
      (await call(client.listBlocked({ accountId: a }))).blocked?.map((x) => x.accountId),
    ).toEqual([b]);
    // Only the blocker can undo it.
    await call(client.unblock({ blockerAccountId: b, blockedAccountId: a }));
    expect((await relationship(a, b)).blocked).toBe(true);
    await call(client.unblock({ blockerAccountId: a, blockedAccountId: b }));
    expect(await relationship(a, b)).toEqual({ blocked: false, activeMatchId: '' });
    // They had matched before: no rematch.
    await like(a, b);
    expect(await like(b, a)).toEqual(NO_MATCH);
  });

  it('after unblocking members who never matched, they can meet again', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await block(a, b);
    await call(client.unblock({ blockerAccountId: a, blockedAccountId: b }));
    await like(a, b);
    expect((await like(b, a)).matched).toBe(true);
  });

  it('caps filter requests at 500', async () => {
    const ids = Array.from({ length: 501 }, () => randomUUID());
    expect(
      await grpcError(
        call(client.filterVisible({ viewerAccountId: randomUUID(), candidateAccountIds: ids })),
      ),
    ).toBe(status.INVALID_ARGUMENT);
  });
});

describe('events', () => {
  it('reach Kafka through the outbox relay, as ids only', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    await like(a, b);
    const { matchId } = await like(b, a);
    await expect
      .poll(() => bus.published.some((p) => p.key === matchId), { timeout: 5_000 })
      .toBe(true);
    const sent = bus.published.find((p) => p.key === matchId);
    expect(sent?.topic).toBe('match.created');
    expect(Object.keys((sent?.event as { data: object }).data).sort()).toEqual([
      'accountIds',
      'matchId',
    ]);
  });
});

describe('account erasure (ADR-0025 d)', () => {
  const erase = async (accountId: string) => {
    const event = createEvent('account.erasure_requested', 'identity', {
      accountId,
      requestedAt: new Date().toISOString(),
    });
    await bus.publish(event.type, accountId, event);
    await bus.drain();
    expect(bus.failures).toEqual([]);
  };
  async function rowsNaming(accountId: string): Promise<number> {
    const { rows } = await db.pool.query<{ n: string }>(
      `select (select count(*) from matching.likes where $1 in (from_id, to_id))
            + (select count(*) from matching.blocks where $1 in (blocker_id, blocked_id))
            + (select count(*) from matching.matches where $1 in (a_id, b_id)) as n`,
      [accountId],
    );
    return Number(rows[0]?.n);
  }

  it('ends matches, deletes every row naming the member, then confirms', async () => {
    const [gone, match, ex, liker, blocker, other1, other2] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await like(gone, match);
    await like(match, gone);
    await like(gone, ex);
    const { matchId: exMatch } = await like(ex, gone);
    await call(client.unmatch({ accountId: ex, matchId: exMatch }));
    await like(liker, gone);
    await block(blocker, gone);
    await call(client.pass({ fromAccountId: gone, toAccountId: other1 }));
    // Two other members' match stays exactly as it was.
    const { matchId: untouched } = await (async () => {
      await like(other1, other2);
      return like(other2, other1);
    })();
    expect(await rowsNaming(gone)).toBeGreaterThan(0);

    await erase(gone);

    expect(await rowsNaming(gone)).toBe(0);
    expect(await relationship(match, gone)).toEqual({ blocked: false, activeMatchId: '' });
    expect(await matchesOf(match)).toEqual([]);
    expect((await matchesOf(other1)).map((m) => m.matchId)).toEqual([untouched]);
    // match.ended for the live match (the ex-match had ended already), then the confirmation.
    const topics = await events(gone);
    expect(topics.filter((t) => t === 'match.ended')).toHaveLength(2); // ex's unmatch + erasure
    expect(topics).toContain('account.erasure_confirmed');
    const { rows } = await db.pool.query<{ reason: string | null }>(
      `select payload->'data'->>'service' as reason from matching.outbox
        where topic = 'account.erasure_confirmed' and payload::text like $1`,
      [`%${gone}%`],
    );
    expect(rows).toEqual([{ reason: 'matching' }]);
  });

  it('confirms a member with nothing stored, and again on a repeated request', async () => {
    const stranger = randomUUID();
    await erase(stranger);
    await erase(stranger);
    expect((await events(stranger)).filter((t) => t === 'account.erasure_confirmed')).toHaveLength(
      2,
    );
  });
});

describe('private mode and discovery candidates (M3.2, ADR-0026)', () => {
  const candidates = async (viewerAccountId: string, ids: string[], privateIds: string[] = []) =>
    (
      await call(
        client.filterCandidates({
          viewerAccountId,
          candidateAccountIds: ids,
          privateAccountIds: privateIds,
        }),
      )
    ).accountIds ?? [];

  it('shows a private member only to members they liked', async () => {
    const [viewer, liker, other] = [randomUUID(), randomUUID(), randomUUID()];
    await like(liker, viewer);
    const shown = await call(
      client.filterVisible({
        viewerAccountId: viewer,
        candidateAccountIds: [other, liker],
        privateAccountIds: [other, liker],
      }),
    );
    expect(shown.visibleAccountIds).toEqual([liker]);
    expect(await candidates(viewer, [other, liker], [other, liker])).toEqual([liker]);
  });

  it('leaves out members already liked, passed, matched or unmatched, and blocks', async () => {
    const [viewer, liked, passed, matched, ex, blocker, fresh, passedMe] = Array.from(
      { length: 8 },
      () => randomUUID(),
    ) as [string, string, string, string, string, string, string, string];
    await like(viewer, liked);
    await call(client.pass({ fromAccountId: viewer, toAccountId: passed }));
    await like(viewer, matched);
    await like(matched, viewer);
    await like(viewer, ex);
    const { matchId } = await like(ex, viewer);
    await call(client.unmatch({ accountId: ex, matchId }));
    await block(blocker, viewer);
    // Someone who passed on the viewer can still be offered: the viewer is not told.
    await call(client.pass({ fromAccountId: passedMe, toAccountId: viewer }));
    const all = [liked, passed, matched, ex, blocker, fresh, passedMe, viewer];
    expect(await candidates(viewer, all)).toEqual([fresh, passedMe]);
    // FilterVisible only hides blocks.
    expect(await visible(viewer, all)).toEqual([liked, passed, matched, ex, fresh, passedMe]);
  });
});

describe('reporting after a match ends (ADR-0031 i)', () => {
  const pastOf = async (accountId: string, pageSize = 0, pageToken = '') =>
    call(client.listPastMatches({ accountId, pageSize, pageToken }));
  const reportable = (accountId: string, matchId: string) =>
    call(client.getReportableMatch({ accountId, matchId }));
  async function matched(a: string, b: string) {
    await like(a, b);
    return (await like(b, a)).matchId;
  }

  it('finds a match after an unmatch or a block, either way, for both members', async () => {
    const [me, unmatchedMe, iUnmatched, blockedMe, iBlocked, current] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const m1 = await matched(me, unmatchedMe);
    await call(client.unmatch({ accountId: unmatchedMe, matchId: m1 }));
    const m2 = await matched(me, iUnmatched);
    await call(client.unmatch({ accountId: me, matchId: m2 }));
    const m3 = await matched(me, blockedMe);
    await block(blockedMe, me);
    const m4 = await matched(me, iBlocked);
    await block(me, iBlocked);
    const m5 = await matched(me, current);

    // Most recently ended first; the current match is not a past one.
    const { pastMatches = [] } = await pastOf(me);
    expect(pastMatches.map((p) => [p.matchId, p.otherAccountId])).toEqual([
      [m4, iBlocked],
      [m3, blockedMe],
      [m2, iUnmatched],
      [m1, unmatchedMe],
    ]);
    // Nothing about who ended it or why.
    expect(Object.keys(pastMatches[0] ?? {}).sort()).toEqual([
      'cursor',
      'matchId',
      'otherAccountId',
    ]);

    for (const [matchId, other] of [
      [m1, unmatchedMe],
      [m2, iUnmatched],
      [m3, blockedMe],
      [m4, iBlocked],
      [m5, current],
    ] as const) {
      expect((await reportable(me, matchId)).otherAccountId).toBe(other);
      expect((await reportable(other, matchId)).otherAccountId).toBe(me);
    }
  });

  it('pages past matches, and refuses anyone who was never in the match', async () => {
    const me = randomUUID();
    const others = Array.from({ length: 3 }, () => randomUUID());
    const ids: string[] = [];
    for (const other of others) {
      const matchId = await matched(me, other);
      await call(client.unmatch({ accountId: me, matchId }));
      ids.push(matchId);
    }
    const first = await pastOf(me, 2);
    const second = await pastOf(me, 2, first.nextPageToken);
    expect(
      [...(first.pastMatches ?? []), ...(second.pastMatches ?? [])].map((p) => p.matchId),
    ).toEqual([...ids].reverse());
    expect(second.nextPageToken).toBe('');
    expect((await pastOf(randomUUID())).pastMatches ?? []).toEqual([]);
    expect(await grpcError(reportable(randomUUID(), ids[0] ?? ''))).toBe(status.NOT_FOUND);
    expect(await grpcError(reportable(me, randomUUID()))).toBe(status.NOT_FOUND);
    expect(await grpcError(call(client.listPastMatches({ accountId: me, pageToken: 'x' })))).toBe(
      status.INVALID_ARGUMENT,
    );
  });
});
