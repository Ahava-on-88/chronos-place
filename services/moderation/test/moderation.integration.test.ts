import { randomBytes, randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { ReportCategory } from '@chronos/contracts/moderation';
import { status } from '@grpc/grpc-js';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

let db: TestDatabase;
let service: Awaited<ReturnType<typeof startService>>;

beforeAll(async () => {
  db = await startTestDatabase();
  await runMigrations(db.url);
  service = await startService(db.url);
});
afterAll(async () => {
  await service.stop();
  await db.stop();
});

const sealed = () => ({ keyId: 'mod-2026-1', ciphertext: randomBytes(200) });
const report = (extra: object = {}) => ({
  reportId: randomUUID(),
  reporterAccountId: randomUUID(),
  subjectAccountId: randomUUID(),
  matchId: randomUUID(),
  category: ReportCategory.REPORT_CATEGORY_HARASSMENT,
  evidence: sealed(),
  ...extra,
});
const code = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (e: unknown) => (e as { code?: number }).code,
  );
const row = async (id: string) =>
  (
    await db.pool.query<{ severity: string; reporter_id: string | null; category: string }>(
      'select severity, reporter_id, category from moderation.reports where id = $1',
      [id],
    )
  ).rows[0];

describe('SubmitReport (ADR-0031)', () => {
  it('stores the report, its sealed evidence as given, and report.created without the category', async () => {
    const input = report({ category: ReportCategory.REPORT_CATEGORY_OUTING_THREAT });
    const result = await call(service.client.submitReport(input));
    expect(result).toMatchObject({ reportId: input.reportId, status: 1 });
    expect(await row(input.reportId)).toMatchObject({
      severity: 'critical',
      category: 'outing_threat',
    });
    const { rows } = await db.pool.query<{ key_id: string; ciphertext: Buffer }>(
      'select key_id, ciphertext from moderation.evidence where report_id = $1',
      [input.reportId],
    );
    expect(rows[0]?.key_id).toBe('mod-2026-1');
    expect(rows[0]?.ciphertext.equals(input.evidence.ciphertext)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const event = service.bus.published.find(
      (p) => p.topic === 'report.created' && JSON.stringify(p.event).includes(input.reportId),
    );
    expect((event?.event as { data: unknown }).data).toEqual({
      reportId: input.reportId,
      subjectId: input.subjectAccountId,
      severity: 'critical',
    });
  });

  it('sets severity from the category, never from the caller', async () => {
    const expected: [number, string][] = [
      [ReportCategory.REPORT_CATEGORY_UNDERAGE, 'critical'],
      [ReportCategory.REPORT_CATEGORY_SCAM, 'high'],
      [ReportCategory.REPORT_CATEGORY_FAKE, 'medium'],
      [ReportCategory.REPORT_CATEGORY_OTHER, 'low'],
    ];
    for (const [category, severity] of expected) {
      const input = report({ category, severity: 'low' });
      await call(service.client.submitReport(input));
      expect((await row(input.reportId))?.severity).toBe(severity);
    }
  });

  it('accepts a report without evidence, and a repeat returns the first', async () => {
    const input = report({ evidence: undefined, matchId: '' });
    const first = await call(service.client.submitReport(input));
    const again = await call(service.client.submitReport(input));
    expect(again.reportId).toBe(first.reportId);
    const { rows } = await db.pool.query('select 1 from moderation.reports where id = $1', [
      input.reportId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('refuses someone else’s report id, oneself, unknown categories and bad evidence', async () => {
    const taken = report();
    await call(service.client.submitReport(taken));
    const self = randomUUID();
    for (const bad of [
      { ...report(), reportId: taken.reportId },
      report({ reporterAccountId: self, subjectAccountId: self }),
      report({ category: 0 }),
      report({ category: 99 }),
      report({ evidence: { keyId: 'k', ciphertext: randomBytes(10) } }),
      report({ evidence: { keyId: 'k', ciphertext: randomBytes(256 * 1024 + 1) } }),
      report({ evidence: { keyId: 'bad key id!', ciphertext: randomBytes(100) } }),
    ])
      expect(await code(call(service.client.submitReport(bad)))).toBe(status.INVALID_ARGUMENT);
  });

  it('unlinks an erased reporter and confirms, keeping reports about them', async () => {
    const reporter = randomUUID();
    const mine = report({ reporterAccountId: reporter });
    const aboutThem = report({ subjectAccountId: reporter });
    await call(service.client.submitReport(mine));
    await call(service.client.submitReport(aboutThem));
    await service.bus.publish(
      'account.erasure_requested',
      reporter,
      createEvent('account.erasure_requested', 'identity', {
        accountId: reporter,
        requestedAt: new Date().toISOString(),
      }),
    );
    await service.bus.drain();
    expect((await row(mine.reportId))?.reporter_id).toBeNull();
    expect(await row(aboutThem.reportId)).toBeDefined();
    const { rows } = await db.pool.query<{ payload: { data: unknown } }>(
      `select payload from moderation.outbox where topic = 'account.erasure_confirmed' and payload::text like $1`,
      [`%${reporter}%`],
    );
    expect(rows.map((r) => r.payload.data)).toEqual([
      { accountId: reporter, service: 'moderation' },
    ]);
  });
});
