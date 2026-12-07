import { createEvent } from '@chronos/contracts/events';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { type CATEGORIES, evidence, outbox, reports, type SEVERITIES } from '../db/schema.js';
import { outboxValues } from '../events/outbox.js';

export type Category = (typeof CATEGORIES)[number];
export type Severity = (typeof SEVERITIES)[number];

/** ADR-0031 c (approved): how urgent each category is for moderators. */
export const SEVERITY: Record<Category, Severity> = {
  outing_threat: 'critical',
  underage: 'critical',
  harassment: 'high',
  scam: 'high',
  fake: 'medium',
  other: 'low',
};

export interface NewReport {
  id: string;
  reporterId: string;
  subjectId: string;
  matchId: string | undefined;
  category: Category;
  evidence: { keyId: string; ciphertext: Buffer } | undefined;
}

export class ReportStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  /**
   * Records a report, its sealed evidence and report.created together. A repeat of the same id by
   * the same reporter returns the first; the same id from someone else is refused (undefined).
   */
  async submit(input: NewReport): Promise<{ id: string; createdAt: Date } | undefined> {
    return this.#db.transaction(async (tx) => {
      const createdAt = this.#now();
      const severity = SEVERITY[input.category];
      const [row] = await tx
        .insert(reports)
        .values({
          id: input.id,
          reporterId: input.reporterId,
          subjectId: input.subjectId,
          matchId: input.matchId ?? null,
          category: input.category,
          severity,
          createdAt,
        })
        .onConflictDoNothing()
        .returning({ id: reports.id, createdAt: reports.createdAt });
      if (!row) {
        const [existing] = await tx
          .select({ id: reports.id, createdAt: reports.createdAt, reporterId: reports.reporterId })
          .from(reports)
          .where(eq(reports.id, input.id));
        return existing?.reporterId === input.reporterId
          ? { id: existing.id, createdAt: existing.createdAt }
          : undefined;
      }
      if (input.evidence)
        await tx.insert(evidence).values({ reportId: row.id, ...input.evidence, createdAt });
      await tx.insert(outbox).values(
        outboxValues(
          createEvent(
            'report.created',
            'moderation',
            // Never the category: severity is all queues need, and "outing threat" implies health.
            { reportId: row.id, subjectId: input.subjectId, severity },
            { now: createdAt },
          ),
        ),
      );
      return row;
    });
  }

  /**
   * Account erasure (ADR-0031 g): unlinks the member from reports they made. Reports about them
   * stay as safety records pending counsel's retention decision.
   */
  async erase(accountId: string): Promise<number> {
    return this.#db.transaction(async (tx) => {
      const unlinked = await tx
        .update(reports)
        .set({ reporterId: null })
        .where(eq(reports.reporterId, accountId))
        .returning({ id: reports.id });
      await tx
        .insert(outbox)
        .values(
          outboxValues(
            createEvent(
              'account.erasure_confirmed',
              'moderation',
              { accountId, service: 'moderation' },
              { now: this.#now() },
            ),
          ),
        );
      return unlinked.length;
    });
  }
}
