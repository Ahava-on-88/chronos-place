/**
 * Payments tables in the core database, `payments` schema (TASKS M6.2). Migrations are generated
 * from this file and forward-only. Only the plan and its end date are kept: no prices, store ids,
 * receipts or subscriber attributes.
 */
import { index, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { TIERS } from '../revenuecat.js';

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const payments = pgSchema('payments');

export const entitlements = payments.table('entitlements', {
  accountId: uuid('account_id').primaryKey(),
  tier: text('tier', { enum: TIERS }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  /** When RevenueCat produced the event this row reflects; older events are ignored. */
  sourceEventAt: timestamp('source_event_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** RevenueCat event ids already handled: RevenueCat retries until it gets a 200. */
export const webhookEvents = payments.table('webhook_events', {
  eventId: text('event_id').primaryKey(),
  createdAt,
});

/** Events waiting to be published (entitlement.changed, account.erasure_confirmed). */
export const outbox = payments.table(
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
