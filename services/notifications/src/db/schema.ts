/**
 * Notifications tables in the core database, `notifications` schema (TASKS M6.1). Migrations are
 * generated from this file and forward-only. No notification text is stored: templates are fixed.
 */
import { index, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const notifications = pgSchema('notifications');

/** Web Push subscriptions. The endpoint is a capability URL: never logged. */
export const pushSubscriptions = notifications.table(
  'push_subscriptions',
  {
    endpoint: text('endpoint').primaryKey(),
    accountId: uuid('account_id').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt,
  },
  (t) => [index('push_subscriptions_account_idx').on(t.accountId)],
);

/** Events already handled, so a redelivered match.created doesn't push twice (spec 7). */
export const processedEvents = notifications.table('processed_events', {
  eventId: uuid('event_id').primaryKey(),
  createdAt,
});

/** Events waiting to be published (account.erasure_confirmed). */
export const outbox = notifications.table(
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
