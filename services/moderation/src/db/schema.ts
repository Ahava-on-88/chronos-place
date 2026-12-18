/**
 * Moderation tables in the core database, `moderation` schema: report intake (ADR-0031, TASKS M4.5)
 * and review and enforcement (TASKS M5.1). Migrations are generated from this file and forward-only.
 *
 * Evidence is ciphertext sealed on the reporter's device to the moderation key; this service can't
 * open it. No note or message text is ever stored in the clear.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });
const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const moderation = pgSchema('moderation');

export const CATEGORIES = [
  'scam',
  'harassment',
  'outing_threat',
  'fake',
  'underage',
  'other',
] as const;
export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export const STATUSES = ['received', 'in_review', 'actioned', 'dismissed'] as const;
export const ACTIONS = ['no_action', 'warn', 'suspend', 'ban', 'remove_photo'] as const;
/** Why a report was closed. Codes only: a moderator's free text could name a condition. */
export const REASONS = [
  'scam',
  'harassment',
  'outing_threat',
  'fake_profile',
  'underage',
  'prohibited_photo',
  'other_policy',
  'not_a_violation',
] as const;

export const reports = moderation.table(
  'reports',
  {
    /** Chosen by the reporter's app; the evidence is sealed with it as AAD. */
    id: uuid('id').primaryKey(),
    /** Null once the reporter's account is erased (ADR-0031 g). */
    reporterId: uuid('reporter_id'),
    subjectId: uuid('subject_id').notNull(),
    matchId: uuid('match_id'),
    category: text('category', { enum: CATEGORIES }).notNull(),
    severity: text('severity', { enum: SEVERITIES }).notNull(),
    status: text('status', { enum: STATUSES }).notNull().default('received'),
    /** The moderator reviewing it (staff identity from the admin console, TASKS M5.2). */
    reviewerStaffId: text('reviewer_staff_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [
    check('reports_not_self', sql`${t.reporterId} is null or ${t.reporterId} <> ${t.subjectId}`),
    index('reports_reporter_idx').on(t.reporterId),
    index('reports_subject_idx').on(t.subjectId, t.createdAt),
    index('reports_queue_idx').on(t.status, t.severity, t.createdAt),
  ],
);

/** The sealed bundle (chosen messages and note). One per report at most. */
export const evidence = moderation.table(
  'evidence',
  {
    reportId: uuid('report_id')
      .primaryKey()
      .references(() => reports.id, { onDelete: 'cascade' }),
    keyId: text('key_id').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    createdAt,
  },
  (t) => [check('evidence_size', sql`octet_length(${t.ciphertext}) between 33 and 262144`)],
);

/**
 * Every enforcement decision (TASKS M5.1). Append-only: a trigger in the migration refuses updates
 * and deletes, so the record of who did what stands. Kept, like reports about a member, after that
 * member's erasure, pending counsel's retention decision (ADR-0031 g).
 */
export const actions = moderation.table(
  'actions',
  {
    id: uuid('id').primaryKey(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id),
    subjectId: uuid('subject_id').notNull(),
    staffId: text('staff_id').notNull(),
    action: text('action', { enum: ACTIONS }).notNull(),
    reason: text('reason', { enum: REASONS }).notNull(),
    /** End of a suspension; null for every other action. */
    until: timestamp('until', { withTimezone: true }),
    /** The photo removed; null for every other action. */
    photoId: uuid('photo_id'),
    createdAt,
  },
  (t) => [
    index('actions_subject_idx').on(t.subjectId, t.createdAt),
    index('actions_report_idx').on(t.reportId),
    check('actions_until', sql`(${t.action} = 'suspend') = (${t.until} is not null)`),
    check('actions_photo', sql`(${t.action} = 'remove_photo') = (${t.photoId} is not null)`),
  ],
);

/** Events waiting to be published (report.created, account.erasure_confirmed). */
export const outbox = moderation.table(
  'outbox',
  {
    id: uuid('id').primaryKey(),
    topic: text('topic').notNull(),
    partitionKey: text('partition_key').notNull(),
    payload: jsonb('payload').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [index('outbox_pending_idx').on(t.publishedAt, t.nextAttemptAt)],
);
