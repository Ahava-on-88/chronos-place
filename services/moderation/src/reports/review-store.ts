import { randomUUID } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { type ACTIONS, actions, evidence, outbox, type REASONS, reports } from '../db/schema.js';
import { outboxValues } from '../events/outbox.js';
import type { Category, Severity } from './report-store.js';

export type Action = (typeof ACTIONS)[number];
export type Reason = (typeof REASONS)[number];
export type Status = 'received' | 'in_review' | 'actioned' | 'dismissed';

/**
 * How soon a report of each severity should get a moderator's response (TASKS M5.1). Outing threats
 * and possible minors: 15 minutes, from the backlog. The other three are proposed and wait for
 * approval with the moderation team's staffing plan.
 */
export const RESPONSE_TARGET_MINUTES: Record<Severity, number> = {
  critical: 15,
  high: 4 * 60,
  medium: 24 * 60,
  low: 72 * 60,
};

const RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const OPEN: Status[] = ['received', 'in_review'];
export const MAX_PAGE = 100;
export const DEFAULT_PAGE = 50;
export const MAX_SUSPEND_DAYS = 365;

export interface QueueItem {
  reportId: string;
  subjectId: string;
  category: Category;
  severity: Severity;
  status: Status;
  createdAt: Date;
  dueAt: Date;
  overdue: boolean;
  reviewerStaffId: string | undefined;
  hasEvidence: boolean;
}

/** Where the next page starts. Opaque to callers. */
const cursor = z.object({ r: z.number().int().min(1).max(4), t: z.iso.datetime(), i: z.uuid() });
type Cursor = z.infer<typeof cursor>;

export const encodeCursor = (c: Cursor): string =>
  Buffer.from(JSON.stringify(c)).toString('base64url');
export function decodeCursor(token: string): Cursor | undefined {
  try {
    const parsed = cursor.safeParse(JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const dueAt = (createdAt: Date, severity: Severity): Date =>
  new Date(createdAt.getTime() + RESPONSE_TARGET_MINUTES[severity] * 60_000);

export interface Resolution {
  reportId: string;
  staffId: string;
  action: Action;
  reason: Reason;
  suspendDays: number | undefined;
  photoId: string | undefined;
}

/** Why a decision was refused. Never says whose claim is in the way. */
export type Refusal = 'not_found' | 'not_claimable' | 'not_yours' | 'invalid';

/** Checks that the action and reason fit together. */
export function checkResolution(r: Resolution): boolean {
  if ((r.action === 'no_action') !== (r.reason === 'not_a_violation')) return false;
  if ((r.action === 'suspend') !== (r.suspendDays !== undefined)) return false;
  if (r.suspendDays !== undefined && (r.suspendDays < 1 || r.suspendDays > MAX_SUSPEND_DAYS))
    return false;
  return (r.action === 'remove_photo') === (r.photoId !== undefined);
}

/** Review queues and enforcement (TASKS M5.1). */
export class ReviewStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  /** Open reports, most severe first, then oldest. */
  async queue(
    pageSize: number,
    after: Cursor | undefined,
  ): Promise<{ items: QueueItem[]; next: string | undefined }> {
    const rank = sql<number>`(case ${reports.severity} when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end)`;
    const conditions: SQL[] = [inArray(reports.status, OPEN)];
    if (after) {
      const at = new Date(after.t);
      const page = or(
        sql`${rank} < ${after.r}`,
        and(
          sql`${rank} = ${after.r}`,
          sql`(${reports.createdAt}, ${reports.id}) > (${at}, ${after.i})`,
        ),
      );
      if (page) conditions.push(page);
    }
    const rows = await this.#db
      .select({
        id: reports.id,
        subjectId: reports.subjectId,
        category: reports.category,
        severity: reports.severity,
        status: reports.status,
        createdAt: reports.createdAt,
        reviewerStaffId: reports.reviewerStaffId,
        evidence: evidence.reportId,
      })
      .from(reports)
      .leftJoin(evidence, eq(evidence.reportId, reports.id))
      .where(and(...conditions))
      .orderBy(sql`${rank} desc`, reports.createdAt, reports.id)
      .limit(pageSize + 1);
    const now = this.#now();
    const items = rows.slice(0, pageSize).map((row) => this.#item(row, now));
    const last = items.at(-1);
    return {
      items,
      next:
        rows.length > pageSize && last
          ? encodeCursor({
              r: RANK[last.severity],
              t: last.createdAt.toISOString(),
              i: last.reportId,
            })
          : undefined,
    };
  }

  /** A moderator takes an open report. Claiming it again is harmless; someone else's is refused. */
  async claim(reportId: string, staffId: string): Promise<QueueItem | Refusal> {
    const [claimed] = await this.#db
      .update(reports)
      .set({ status: 'in_review', reviewerStaffId: staffId, claimedAt: this.#now() })
      .where(
        and(
          eq(reports.id, reportId),
          or(
            eq(reports.status, 'received'),
            and(eq(reports.status, 'in_review'), eq(reports.reviewerStaffId, staffId)),
          ),
        ),
      )
      .returning({ id: reports.id });
    if (!claimed) return (await this.#exists(reportId)) ? 'not_claimable' : 'not_found';
    const item = await this.#find(reportId);
    return item ?? 'not_found';
  }

  /**
   * Closes a report the moderator has claimed: records the action (append-only), and publishes
   * member.sanctioned or photo.removed, and report.resolved for the reporter, in one transaction.
   */
  async resolve(input: Resolution): Promise<{ actionId: string; status: Status } | Refusal> {
    if (!checkResolution(input)) return 'invalid';
    return this.#db.transaction(async (tx) => {
      const [report] = await tx
        .select({
          status: reports.status,
          reviewerStaffId: reports.reviewerStaffId,
          subjectId: reports.subjectId,
          reporterId: reports.reporterId,
        })
        .from(reports)
        .where(eq(reports.id, input.reportId))
        .for('update');
      if (!report) return 'not_found';
      if (report.status !== 'in_review' || report.reviewerStaffId !== input.staffId)
        return 'not_yours';

      const now = this.#now();
      const until =
        input.suspendDays === undefined
          ? undefined
          : new Date(now.getTime() + input.suspendDays * 86_400_000);
      const actionId = randomUUID();
      await tx.insert(actions).values({
        id: actionId,
        reportId: input.reportId,
        subjectId: report.subjectId,
        staffId: input.staffId,
        action: input.action,
        reason: input.reason,
        until: until ?? null,
        photoId: input.photoId ?? null,
        createdAt: now,
      });
      const status: Status = input.action === 'no_action' ? 'dismissed' : 'actioned';
      await tx
        .update(reports)
        .set({ status, resolvedAt: now })
        .where(eq(reports.id, input.reportId));

      const events = [];
      if (input.action === 'warn' || input.action === 'suspend' || input.action === 'ban')
        events.push(
          createEvent(
            'member.sanctioned',
            'moderation',
            {
              accountId: report.subjectId,
              action: input.action,
              ...(until ? { until: until.toISOString() } : {}),
            },
            { now },
          ),
        );
      if (input.action === 'remove_photo' && input.photoId)
        events.push(
          createEvent(
            'photo.removed',
            'moderation',
            { photoId: input.photoId, accountId: report.subjectId },
            { now },
          ),
        );
      // An erased reporter has nobody left to tell.
      if (report.reporterId)
        events.push(
          createEvent(
            'report.resolved',
            'moderation',
            {
              reportId: input.reportId,
              reporterId: report.reporterId,
              outcome: status === 'actioned' ? 'action_taken' : 'no_action',
            },
            { now },
          ),
        );
      for (const event of events) await tx.insert(outbox).values(outboxValues(event));
      return { actionId, status };
    });
  }

  async #exists(reportId: string): Promise<boolean> {
    const [row] = await this.#db
      .select({ id: reports.id })
      .from(reports)
      .where(eq(reports.id, reportId));
    return row !== undefined;
  }

  async #find(reportId: string): Promise<QueueItem | undefined> {
    const [row] = await this.#db
      .select({
        id: reports.id,
        subjectId: reports.subjectId,
        category: reports.category,
        severity: reports.severity,
        status: reports.status,
        createdAt: reports.createdAt,
        reviewerStaffId: reports.reviewerStaffId,
        evidence: evidence.reportId,
      })
      .from(reports)
      .leftJoin(evidence, eq(evidence.reportId, reports.id))
      .where(eq(reports.id, reportId));
    return row ? this.#item(row, this.#now()) : undefined;
  }

  #item(
    row: {
      id: string;
      subjectId: string;
      category: Category;
      severity: Severity;
      status: Status;
      createdAt: Date;
      reviewerStaffId: string | null;
      evidence: string | null;
    },
    now: Date,
  ): QueueItem {
    const due = dueAt(row.createdAt, row.severity);
    return {
      reportId: row.id,
      subjectId: row.subjectId,
      category: row.category,
      severity: row.severity,
      status: row.status,
      createdAt: row.createdAt,
      dueAt: due,
      // Only open reports can be late.
      overdue: OPEN.includes(row.status) && due.getTime() < now.getTime(),
      reviewerStaffId: row.reviewerStaffId ?? undefined,
      hasEvidence: row.evidence !== null,
    };
  }
}
