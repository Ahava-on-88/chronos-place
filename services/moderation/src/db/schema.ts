/**
 * Moderation tables in the core database, `moderation` schema (ADR-0031, TASKS M4.5). Intake only:
 * queues, review and enforcement are M5. Migrations are generated from this file and forward-only.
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
    status: text('status', { enum: ['received'] })
      .notNull()
      .default('received'),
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
