import { randomUUID } from 'node:crypto';
import { Action, Reason, ReportCategory } from '@chronos/contracts/moderation';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { startService } from './support/service.js';

/**
 * A report about a threat to out someone carries the worst content there is. The evidence should
 * already be sealed, but the harness plants health text as the evidence bytes (the case of a bug in
 * an app) and checks the service never lets it out: not in logs, events or errors (rule 3).
 */
describe('moderation privacy', () => {
  const privacy = usePrivacyHarness();
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, {
      logger: createLogger({
        service: 'moderation',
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

  it('never logs, publishes or echoes evidence or the category', async () => {
    const health = privacy.markers.healthText();
    const evidence = { keyId: 'mod-1', ciphertext: Buffer.from(`${health} `.repeat(8)) };
    const base = {
      reporterAccountId: randomUUID(),
      subjectAccountId: randomUUID(),
      category: ReportCategory.REPORT_CATEGORY_OUTING_THREAT,
      evidence,
    };
    await call(service.client.submitReport({ reportId: randomUUID(), ...base }));
    await call(service.client.submitReport({ reportId: randomUUID(), ...base, category: 0 })).catch(
      (err: unknown) => {
        privacy.grpc.recordError(err);
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    for (const { topic, key, event } of service.bus.published) {
      privacy.events.publish(topic, event, key);
      expect(JSON.stringify(event)).not.toMatch(/outing/i);
    }
    expect(service.bus.published.map((p) => p.topic)).toContain('report.created');
  });

  it('never logs, publishes or echoes the category or reason of a decision (M5.1)', async () => {
    const reportId = randomUUID();
    await call(
      service.client.submitReport({
        reportId,
        reporterAccountId: randomUUID(),
        subjectAccountId: randomUUID(),
        category: ReportCategory.REPORT_CATEGORY_OUTING_THREAT,
      }),
    );
    await call(service.client.claimReport({ reportId, staffId: 'mod-1' }));
    // A bad request first: its error must not echo anything back.
    await call(
      service.client.resolveReport({
        reportId,
        staffId: 'mod-1',
        action: Action.ACTION_BAN,
        reason: Reason.REASON_NOT_A_VIOLATION,
      }),
    ).catch((err: unknown) => {
      privacy.grpc.recordError(err);
      expect(String(err)).not.toMatch(/outing|reason|violation/i);
    });
    await call(
      service.client.resolveReport({
        reportId,
        staffId: 'mod-1',
        action: Action.ACTION_BAN,
        reason: Reason.REASON_OUTING_THREAT,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const decided = service.bus.published.filter((p) =>
      ['member.sanctioned', 'report.resolved'].includes(p.topic),
    );
    expect(decided.map((p) => p.topic).sort()).toEqual(['member.sanctioned', 'report.resolved']);
    for (const { topic, key, event } of decided) {
      privacy.events.publish(topic, event, key);
      expect(JSON.stringify(event)).not.toMatch(/outing|reason|categor/i);
    }
  });
});
