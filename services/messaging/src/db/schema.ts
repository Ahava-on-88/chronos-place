/**
 * Messaging tables in the core database, in the `messaging` Postgres schema (ADR-0029, TASKS M4.2).
 * Only the messaging service reads or writes them. Migrations are generated from this file with
 * `pnpm --filter @chronos/messaging db:generate` and are forward-only.
 *
 * Public keys and ciphertext only: the service cannot read a message (ADR-0028). No profile text,
 * no health data. Rows are keyed by account id; account erasure removes them (ADR-0025).
 */
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const messaging = pgSchema('messaging');

export const ENVELOPE_KINDS = ['pre_key', 'message'] as const;

/** A member's chat device. One per account at GA (ADR-0003); a new identity key replaces it. */
export const devices = messaging.table(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull(),
    /** Curve25519, unpadded base64. */
    identityKey: text('identity_key').notNull(),
    /** Ed25519, unpadded base64. */
    signingKey: text('signing_key').notNull(),
    createdAt,
  },
  (t) => [uniqueIndex('devices_account_unique').on(t.accountId)],
);

/** The device's signed fallback key, used when its one-time keys run out. */
export const fallbackKeys = messaging.table('fallback_keys', {
  deviceId: uuid('device_id')
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  keyId: text('key_id').notNull(),
  publicKey: text('public_key').notNull(),
  signature: text('signature').notNull(),
  createdAt,
});

/** Signed one-time keys, each handed out once and deleted as it is. At most 100 per device. */
export const oneTimeKeys = messaging.table(
  'one_time_keys',
  {
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    keyId: text('key_id').notNull(),
    publicKey: text('public_key').notNull(),
    signature: text('signature').notNull(),
    createdAt,
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.keyId] }),
    index('one_time_keys_claim_idx').on(t.deviceId, t.createdAt),
  ],
);

/**
 * An encrypted message waiting for its recipient's device. Deleted on ack, when the match ends or
 * either member blocks, on erasure, and 30 days after sending. Replacing the recipient's device
 * deletes it too (nothing could decrypt it).
 */
export const envelopes = messaging.table(
  'envelopes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    senderAccountId: uuid('sender_account_id').notNull(),
    /** Not a foreign key: the sender replacing their device does not take back what they sent. */
    senderDeviceId: uuid('sender_device_id').notNull(),
    recipientAccountId: uuid('recipient_account_id').notNull(),
    recipientDeviceId: uuid('recipient_device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    matchId: uuid('match_id').notNull(),
    kind: text('kind', { enum: ENVELOPE_KINDS }).notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    clientMessageId: uuid('client_message_id').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    check('envelopes_kind_check', sql`${t.kind} in ('pre_key', 'message')`),
    check('envelopes_not_self', sql`${t.senderAccountId} <> ${t.recipientAccountId}`),
    check('envelopes_size_check', sql`octet_length(${t.ciphertext}) between 1 and 65536`),
    uniqueIndex('envelopes_client_message_unique').on(t.senderAccountId, t.clientMessageId),
    index('envelopes_inbox_idx').on(t.recipientDeviceId, t.sentAt, t.id),
    index('envelopes_match_idx').on(t.matchId),
    index('envelopes_sender_idx').on(t.senderAccountId),
    index('envelopes_recipient_idx').on(t.recipientAccountId),
    index('envelopes_expiry_idx').on(t.expiresAt),
  ],
);

/**
 * An encrypted chat photo or voice note in storage (ADR-0032). The object is ciphertext under a
 * random key; its file key lives only in the end-to-end encrypted message. Deleted 30 days after
 * upload, or at once when the match ends, either member blocks, or either is erased.
 */
export const attachments = messaging.table(
  'attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    uploaderId: uuid('uploader_id').notNull(),
    recipientId: uuid('recipient_id').notNull(),
    matchId: uuid('match_id').notNull(),
    kind: text('kind', { enum: ['photo', 'voice'] }).notNull(),
    byteLength: integer('byte_length').notNull(),
    objectKey: text('object_key').notNull(),
    createdAt,
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    check('attachments_kind_check', sql`${t.kind} in ('photo', 'voice')`),
    check('attachments_size_check', sql`${t.byteLength} between 1 and 10486784`),
    uniqueIndex('attachments_object_unique').on(t.objectKey),
    index('attachments_match_idx').on(t.matchId),
    index('attachments_uploader_idx').on(t.uploaderId),
    index('attachments_recipient_idx').on(t.recipientId),
    index('attachments_expiry_idx').on(t.expiresAt),
  ],
);

/** Events waiting to be published (only account.erasure_confirmed); same shape as matching's. */
export const outbox = messaging.table(
  'outbox',
  {
    /** The event's eventId, which consumers dedupe on. */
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
