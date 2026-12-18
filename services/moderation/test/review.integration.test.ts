import { randomBytes, randomUUID } from 'node:crypto';
import {
  Action,
  Reason,
  ReportCategory,
  ReportStatus,
  Severity,
} from '@chronos/contracts/moderation';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService, type WireItem } from './support/service.js';

let db: TestDatabase;
let service: Awaited<ReturnType<typeof startService>>;
let clock = new Date('2026-12-17T10:00:00.000Z');
const tick = (minutes: number) => {
  clock = new Date(clock.getTime() + minutes * 60_000);
};

beforeAll(async () => {
  db = await startTestDatabase();
  await runMigrations(db.url);
  service = await startService(db.url, { now: () => clock });
});
afterAll(async () => {
  await service.stop();
  await db.stop();
});
beforeEach(async () => {
  // Each test starts from an empty queue. Actions are append-only, so reports with actions are
  // closed rather than deleted, and closed reports never show in the queue.
  await db.pool.query(
    `update moderation.reports set status = 'dismissed' where status in ('received', 'in_review')`,
  );
});

const MOD = 'mod-1';
const OTHER = 'mod-2';
const submit = async (category: number, extra: object = {}) => {
  const input = {
    reportId: randomUUID(),
    reporterAccountId: randomUUID(),
    subjectAccountId: randomUUID(),
    category,
    evidence: { keyId: 'mod-2026-1', ciphertext: randomBytes(64) },
    ...extra,
  };
  await call(service.client.submitReport(input));
  return input;
};
const queue = async (pageSize = 50, pageToken = '') =>
  call(service.client.listQueue({ staffId: MOD, pageSize, pageToken }));
const code = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (e: unknown) => (e as { code?: number }).code,
  );
const published = async (topic: string, id: string) => {
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  return service.bus.published
    .filter((p) => p.topic === topic && JSON.stringify(p.event).includes(id))
    .map((p) => (p.event as { data: unknown }).data);
};

describe('ListQueue (TASKS M5.1)', () => {
  it('puts threats to out someone at the top, then by severity, oldest first', async () => {
    const other = await submit(ReportCategory.REPORT_CATEGORY_OTHER);
    tick(1);
    const scamOld = await submit(ReportCategory.REPORT_CATEGORY_SCAM);
    tick(1);
    const outing = await submit(ReportCategory.REPORT_CATEGORY_OUTING_THREAT);
    tick(1);
    const fake = await submit(ReportCategory.REPORT_CATEGORY_FAKE);
    tick(1);
    const scamNew = await submit(ReportCategory.REPORT_CATEGORY_HARASSMENT);
    const { items = [] } = await queue();
    expect(items.map((i) => i.reportId)).toEqual([
      outing.reportId,
      scamOld.reportId,
      scamNew.reportId,
      fake.reportId,
      other.reportId,
    ]);
    expect(items[0]).toMatchObject({
      severity: Severity.SEVERITY_CRITICAL,
      category: ReportCategory.REPORT_CATEGORY_OUTING_THREAT,
      status: ReportStatus.REPORT_STATUS_RECEIVED,
      hasEvidence: true,
      overdue: false,
    });
  });

  it('marks a critical report overdue after 15 minutes, and a high one not yet', async () => {
    const outing = await submit(ReportCategory.REPORT_CATEGORY_OUTING_THREAT);
    const scam = await submit(ReportCategory.REPORT_CATEGORY_SCAM);
    tick(15);
    let items: WireItem[] = (await queue()).items ?? [];
    expect(items.find((i) => i.reportId === outing.reportId)?.overdue).toBe(false);
    tick(1);
    items = (await queue()).items ?? [];
    expect(items.find((i) => i.reportId === outing.reportId)?.overdue).toBe(true);
    expect(items.find((i) => i.reportId === scam.reportId)?.overdue).toBe(false);
  });

  it('pages without skipping or repeating, and refuses a made-up token', async () => {
    const ids = new Set<string>();
    for (let n = 0; n < 5; n += 1) {
      ids.add(
        (
          await submit(
            n % 2 ? ReportCategory.REPORT_CATEGORY_SCAM : ReportCategory.REPORT_CATEGORY_FAKE,
          )
        ).reportId,
      );
      tick(1);
    }
    const seen: string[] = [];
    let token = '';
    do {
      const page = await queue(2, token);
      seen.push(...(page.items ?? []).map((i) => i.reportId));
      token = page.nextPageToken;
    } while (token !== '');
    expect(seen).toHaveLength(5);
    expect(new Set(seen)).toEqual(ids);
    expect(await code(queue(2, 'not-a-token'))).toBe(status.INVALID_ARGUMENT);
  });
});

describe('ClaimReport and ResolveReport', () => {
  it('gives a report one reviewer at a time', async () => {
    const r = await submit(ReportCategory.REPORT_CATEGORY_SCAM);
    const { item } = await call(service.client.claimReport({ reportId: r.reportId, staffId: MOD }));
    expect(item).toMatchObject({
      status: ReportStatus.REPORT_STATUS_IN_REVIEW,
      reviewerStaffId: MOD,
    });
    await call(service.client.claimReport({ reportId: r.reportId, staffId: MOD }));
    expect(
      await code(call(service.client.claimReport({ reportId: r.reportId, staffId: OTHER }))),
    ).toBe(status.FAILED_PRECONDITION);
    expect(
      await code(call(service.client.claimReport({ reportId: randomUUID(), staffId: OTHER }))),
    ).toBe(status.NOT_FOUND);
  });

  it('refuses a decision from anyone but the reviewer', async () => {
    const r = await submit(ReportCategory.REPORT_CATEGORY_SCAM);
    const decision = {
      reportId: r.reportId,
      action: Action.ACTION_WARN,
      reason: Reason.REASON_SCAM,
    };
    expect(await code(call(service.client.resolveReport({ ...decision, staffId: MOD })))).toBe(
      status.FAILED_PRECONDITION,
    );
    await call(service.client.claimReport({ reportId: r.reportId, staffId: MOD }));
    expect(await code(call(service.client.resolveReport({ ...decision, staffId: OTHER })))).toBe(
      status.FAILED_PRECONDITION,
    );
  });

  it('suspends the subject, tells the reporter, and never says why in either event', async () => {
    const r = await submit(ReportCategory.REPORT_CATEGORY_OUTING_THREAT);
    await call(service.client.claimReport({ reportId: r.reportId, staffId: MOD }));
    const result = await call(
      service.client.resolveReport({
        reportId: r.reportId,
        staffId: MOD,
        action: Action.ACTION_SUSPEND,
        reason: Reason.REASON_OUTING_THREAT,
        suspendDays: 7,
      }),
    );
    expect(result.status).toBe(ReportStatus.REPORT_STATUS_ACTIONED);
    expect(await published('member.sanctioned', r.subjectAccountId)).toEqual([
      {
        accountId: r.subjectAccountId,
        action: 'suspend',
        until: new Date(clock.getTime() + 7 * 86_400_000).toISOString(),
      },
    ]);
    expect(await published('report.resolved', r.reportId)).toEqual([
      { reportId: r.reportId, reporterId: r.reporterAccountId, outcome: 'action_taken' },
    ]);
    const all = JSON.stringify(service.bus.published);
    expect(all).not.toMatch(/outing/);
    // Closed: gone from the queue, and can't be decided twice.
    expect((await queue()).items ?? []).toEqual([]);
    expect(
      await code(
        call(
          service.client.resolveReport({
            reportId: r.reportId,
            staffId: MOD,
            action: Action.ACTION_BAN,
            reason: Reason.REASON_OUTING_THREAT,
          }),
        ),
      ),
    ).toBe(status.FAILED_PRECONDITION);
  });

  it('removes a photo, and dismisses a report with no sanction', async () => {
    const photo = await submit(ReportCategory.REPORT_CATEGORY_OTHER);
    await call(service.client.claimReport({ reportId: photo.reportId, staffId: MOD }));
    const photoId = randomUUID();
    await call(
      service.client.resolveReport({
        reportId: photo.reportId,
        staffId: MOD,
        action: Action.ACTION_REMOVE_PHOTO,
        reason: Reason.REASON_PROHIBITED_PHOTO,
        photoId,
      }),
    );
    expect(await published('photo.removed', photoId)).toEqual([
      { photoId, accountId: photo.subjectAccountId },
    ]);

    const none = await submit(ReportCategory.REPORT_CATEGORY_FAKE);
    await call(service.client.claimReport({ reportId: none.reportId, staffId: MOD }));
    const result = await call(
      service.client.resolveReport({
        reportId: none.reportId,
        staffId: MOD,
        action: Action.ACTION_NO_ACTION,
        reason: Reason.REASON_NOT_A_VIOLATION,
      }),
    );
    expect(result.status).toBe(ReportStatus.REPORT_STATUS_DISMISSED);
    expect(await published('member.sanctioned', none.subjectAccountId)).toEqual([]);
    expect(await published('report.resolved', none.reportId)).toEqual([
      { reportId: none.reportId, reporterId: none.reporterAccountId, outcome: 'no_action' },
    ]);
  });

  it('refuses an action and reason that do not fit together', async () => {
    const r = await submit(ReportCategory.REPORT_CATEGORY_SCAM);
    await call(service.client.claimReport({ reportId: r.reportId, staffId: MOD }));
    for (const bad of [
      { action: Action.ACTION_NO_ACTION, reason: Reason.REASON_SCAM },
      { action: Action.ACTION_SUSPEND, reason: Reason.REASON_SCAM },
      { action: Action.ACTION_REMOVE_PHOTO, reason: Reason.REASON_SCAM },
      { action: Action.ACTION_UNSPECIFIED, reason: Reason.REASON_SCAM },
    ])
      expect(
        await code(
          call(service.client.resolveReport({ reportId: r.reportId, staffId: MOD, ...bad })),
        ),
      ).toBe(status.INVALID_ARGUMENT);
  });

  it('keeps every decision: the record cannot be changed or deleted', async () => {
    const r = await submit(ReportCategory.REPORT_CATEGORY_HARASSMENT);
    await call(service.client.claimReport({ reportId: r.reportId, staffId: MOD }));
    const { actionId } = await call(
      service.client.resolveReport({
        reportId: r.reportId,
        staffId: MOD,
        action: Action.ACTION_BAN,
        reason: Reason.REASON_HARASSMENT,
      }),
    );
    const { rows } = await db.pool.query<{ staff_id: string; action: string; reason: string }>(
      'select staff_id, action, reason from moderation.actions where id = $1',
      [actionId],
    );
    expect(rows).toEqual([{ staff_id: MOD, action: 'ban', reason: 'harassment' }]);
    await expect(
      db.pool.query(`update moderation.actions set action = 'warn' where id = $1`, [actionId]),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.pool.query('delete from moderation.actions where id = $1', [actionId]),
    ).rejects.toThrow(/append-only/);
  });
});
