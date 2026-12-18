/**
 * Date safety tables in the core database, `safety` schema (TASKS M5.7). Migrations are generated
 * from this file and forward-only. Nothing here is about health. The contact's name and address
 * and the member's name are personal data: never logged, never put in events, deleted with the
 * account.
 */
import { sql } from 'drizzle-orm';
import {
  customType,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const safety = pgSchema('safety');

/** One trusted contact per member. Alerts go only to a contact who agreed (confirmedAt set). */
export const trustedContacts = safety.table('trusted_contacts', {
  accountId: uuid('account_id').primaryKey(),
  contactName: text('contact_name').notNull(),
  contactEmail: text('contact_email').notNull(),
  memberName: text('member_name').notNull(),
  /** SHA-256 of the link token while the invitation is open; cleared once the contact agrees. */
  tokenHash: bytea('token_hash').unique(),
  tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  createdAt,
});

/** When invitations were sent, for the limit of 5 a day. Only the time is kept. */
export const invitations = safety.table(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull(),
    createdAt,
  },
  (t) => [index('invitations_account_idx').on(t.accountId, t.createdAt)],
);

export const CHECK_IN_STATES = ['active', 'alerted', 'safe', 'cancelled', 'missed'] as const;

/**
 * Check-ins. `active` until due; then `alerted` (contact emailed) or `missed` (no contact who agreed
 * by then). `active` and `alerted` are open: one per member, until the member says they're safe or
 * cancels. The details are the member's own words for their contact: never logged.
 */
export const checkIns = safety.table(
  'check_ins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    details: text('details'),
    state: text('state', { enum: CHECK_IN_STATES }).notNull().default('active'),
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt,
  },
  (t) => [
    uniqueIndex('check_ins_one_open_idx')
      .on(t.accountId)
      .where(sql`${t.state} in ('active', 'alerted')`),
    index('check_ins_due_idx')
      .on(t.dueAt)
      .where(sql`${t.state} = 'active'`),
  ],
);

/** Events waiting to be published (account.erasure_confirmed). */
export const outbox = safety.table(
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
