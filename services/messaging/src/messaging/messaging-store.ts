import { createEvent } from '@chronos/contracts/events';
import { and, asc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  devices,
  type ENVELOPE_KINDS,
  envelopes,
  fallbackKeys,
  oneTimeKeys,
  outbox,
} from '../db/schema.js';
import { outboxValues } from '../events/outbox.js';

type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];
export type EnvelopeKind = (typeof ENVELOPE_KINDS)[number];

export interface SignedKey {
  keyId: string;
  publicKey: string;
  signature: string;
}

export interface Device {
  id: string;
  identityKey: string;
  signingKey: string;
}

export interface KeyBundle extends Device {
  oneTimeKey: SignedKey | undefined;
  fallbackKey: SignedKey;
}

export interface StoredEnvelope {
  id: string;
  senderAccountId: string;
  senderDeviceId: string;
  matchId: string;
  kind: EnvelopeKind;
  ciphertext: Buffer;
  sentAt: Date;
}

export interface NewEnvelope {
  senderAccountId: string;
  senderDeviceId: string;
  recipientAccountId: string;
  recipientDeviceId: string;
  matchId: string;
  kind: EnvelopeKind;
  ciphertext: Buffer;
  clientMessageId: string;
}

/** Why a publish was refused; the controller turns these into fixed messages. */
export type PublishRefusal = 'fallback_required' | 'pool_full';

const lockAccount = (tx: Tx, accountId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`messaging:${accountId}`}, 0))`);

/**
 * The messaging tables (ADR-0029). Callers check who may talk to whom before calling; the store
 * only keeps the device, key and envelope rules.
 */
export class MessagingStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  /**
   * Creates, updates or replaces the account's device (ADR-0029 c). A different identity or
   * signing key replaces it: the old device's keys and the envelopes waiting for it go with it.
   */
  async publishKeys(input: {
    accountId: string;
    identityKey: string;
    signingKey: string;
    fallbackKey: SignedKey | undefined;
    oneTimeKeys: readonly SignedKey[];
    maxOneTimeKeys: number;
  }): Promise<
    { deviceId: string; oneTimeKeyCount: number; replaced: boolean } | { refused: PublishRefusal }
  > {
    return this.#db.transaction(async (tx) => {
      await lockAccount(tx, input.accountId);
      const [current] = await tx
        .select()
        .from(devices)
        .where(eq(devices.accountId, input.accountId));
      const same =
        current !== undefined &&
        current.identityKey === input.identityKey &&
        current.signingKey === input.signingKey;

      let deviceId: string;
      let replaced = false;
      if (same) {
        deviceId = current.id;
      } else {
        if (input.fallbackKey === undefined) return { refused: 'fallback_required' as const };
        if (current) await tx.delete(devices).where(eq(devices.id, current.id));
        const [created] = await tx
          .insert(devices)
          .values({
            accountId: input.accountId,
            identityKey: input.identityKey,
            signingKey: input.signingKey,
          })
          .returning({ id: devices.id });
        if (!created) throw new Error('device not created');
        deviceId = created.id;
        replaced = true;
      }

      if (input.fallbackKey) {
        const fallback = { deviceId, ...input.fallbackKey, createdAt: this.#now() };
        await tx
          .insert(fallbackKeys)
          .values(fallback)
          .onConflictDoUpdate({
            target: fallbackKeys.deviceId,
            set: {
              keyId: fallback.keyId,
              publicKey: fallback.publicKey,
              signature: fallback.signature,
              createdAt: fallback.createdAt,
            },
          });
      }

      const count = async () =>
        Number(
          (
            await tx
              .select({ n: sql<string>`count(*)` })
              .from(oneTimeKeys)
              .where(eq(oneTimeKeys.deviceId, deviceId))
          )[0]?.n ?? 0,
        );
      if (input.oneTimeKeys.length > 0) {
        const existing = await count();
        if (existing + input.oneTimeKeys.length > input.maxOneTimeKeys)
          return { refused: 'pool_full' as const };
        const at = this.#now();
        await tx
          .insert(oneTimeKeys)
          .values(input.oneTimeKeys.map((k) => ({ deviceId, ...k, createdAt: at })))
          .onConflictDoNothing();
      }
      return { deviceId, oneTimeKeyCount: await count(), replaced };
    });
  }

  async device(accountId: string): Promise<Device | undefined> {
    const [row] = await this.#db
      .select({ id: devices.id, identityKey: devices.identityKey, signingKey: devices.signingKey })
      .from(devices)
      .where(eq(devices.accountId, accountId));
    return row;
  }

  /**
   * The account's device and one of its one-time keys, deleted in the same statement so no key is
   * handed out twice (ADR-0029 b). Falls back to the fallback key when none are left.
   */
  async claimBundle(accountId: string): Promise<KeyBundle | undefined> {
    return this.#db.transaction(async (tx) => {
      const [device] = await tx
        .select({
          id: devices.id,
          identityKey: devices.identityKey,
          signingKey: devices.signingKey,
        })
        .from(devices)
        .where(eq(devices.accountId, accountId));
      if (!device) return undefined;
      const [fallback] = await tx
        .select({
          keyId: fallbackKeys.keyId,
          publicKey: fallbackKeys.publicKey,
          signature: fallbackKeys.signature,
        })
        .from(fallbackKeys)
        .where(eq(fallbackKeys.deviceId, device.id));
      if (!fallback) return undefined;
      const { rows } = await tx.execute<{ key_id: string; public_key: string; signature: string }>(
        sql`delete from ${oneTimeKeys}
             where (device_id, key_id) = (
               select device_id, key_id from ${oneTimeKeys}
                where device_id = ${device.id}
                order by created_at, key_id
                limit 1
                for update skip locked)
         returning key_id, public_key, signature`,
      );
      const [otk] = rows;
      return {
        ...device,
        fallbackKey: fallback,
        oneTimeKey: otk && {
          keyId: otk.key_id,
          publicKey: otk.public_key,
          signature: otk.signature,
        },
      };
    });
  }

  /**
   * Stores an envelope, or returns the one already stored for the same client message id. The
   * caller has checked the match; the recipient device must still be current.
   */
  async send(
    input: NewEnvelope,
    ttlDays: number,
  ): Promise<{ id: string; sentAt: Date; created: boolean } | 'device_changed'> {
    return this.#db.transaction(async (tx) => {
      const sentAt = this.#now();
      const [existing] = await tx
        .select({ id: envelopes.id, sentAt: envelopes.sentAt })
        .from(envelopes)
        .where(
          and(
            eq(envelopes.senderAccountId, input.senderAccountId),
            eq(envelopes.clientMessageId, input.clientMessageId),
          ),
        );
      if (existing) return { ...existing, created: false };
      const [device] = await tx
        .select({ id: devices.id })
        .from(devices)
        .where(eq(devices.accountId, input.recipientAccountId))
        .for('share');
      if (device?.id !== input.recipientDeviceId) return 'device_changed' as const;
      const [row] = await tx
        .insert(envelopes)
        .values({
          ...input,
          sentAt,
          expiresAt: new Date(sentAt.getTime() + ttlDays * 86_400_000),
        })
        .onConflictDoNothing()
        .returning({ id: envelopes.id, sentAt: envelopes.sentAt });
      if (row) return { ...row, created: true };
      // A concurrent send with the same client message id won the race.
      const [winner] = await tx
        .select({ id: envelopes.id, sentAt: envelopes.sentAt })
        .from(envelopes)
        .where(
          and(
            eq(envelopes.senderAccountId, input.senderAccountId),
            eq(envelopes.clientMessageId, input.clientMessageId),
          ),
        );
      if (!winner) throw new Error('envelope not stored');
      return { ...winner, created: false };
    });
  }

  /** Unexpired envelopes for the device, oldest first, after the cursor. */
  async inbox(
    deviceId: string,
    limit: number,
    after?: { sentAt: Date; id: string },
  ): Promise<StoredEnvelope[]> {
    return this.#db
      .select({
        id: envelopes.id,
        senderAccountId: envelopes.senderAccountId,
        senderDeviceId: envelopes.senderDeviceId,
        matchId: envelopes.matchId,
        kind: envelopes.kind,
        ciphertext: envelopes.ciphertext,
        sentAt: envelopes.sentAt,
      })
      .from(envelopes)
      .where(
        and(
          eq(envelopes.recipientDeviceId, deviceId),
          gt(envelopes.expiresAt, this.#now()),
          after
            ? or(
                gt(envelopes.sentAt, after.sentAt),
                and(eq(envelopes.sentAt, after.sentAt), gt(envelopes.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(asc(envelopes.sentAt), asc(envelopes.id))
      .limit(limit);
  }

  /** Deletes the device's envelopes with these ids. Others' ids are ignored. */
  async ack(accountId: string, deviceId: string, ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const deleted = await this.#db
      .delete(envelopes)
      .where(
        and(
          eq(envelopes.recipientAccountId, accountId),
          eq(envelopes.recipientDeviceId, deviceId),
          inArray(envelopes.id, [...ids]),
        ),
      )
      .returning({ id: envelopes.id });
    return deleted.length;
  }

  /** Deletes envelopes by id, for those the recipient may no longer hear from. */
  async drop(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const deleted = await this.#db
      .delete(envelopes)
      .where(inArray(envelopes.id, [...ids]))
      .returning({ id: envelopes.id });
    return deleted.length;
  }

  /** Deletes envelopes past their expiry, at most `batch` at a time. Returns how many. */
  async expire(batch = 5_000): Promise<number> {
    const { rows } = await this.#db.execute<{ id: string }>(
      sql`delete from ${envelopes} where id in (
            select id from ${envelopes} where ${lte(envelopes.expiresAt, this.#now())} limit ${batch})
          returning id`,
    );
    return rows.length;
  }

  /** Undelivered envelopes in an ended match (ADR-0029 f). */
  async deleteMatch(matchId: string): Promise<number> {
    const deleted = await this.#db
      .delete(envelopes)
      .where(eq(envelopes.matchId, matchId))
      .returning({ id: envelopes.id });
    return deleted.length;
  }

  /** Undelivered envelopes between two members, either way (a block, ADR-0029 f). */
  async deletePair(a: string, b: string): Promise<number> {
    const deleted = await this.#db
      .delete(envelopes)
      .where(
        or(
          and(eq(envelopes.senderAccountId, a), eq(envelopes.recipientAccountId, b)),
          and(eq(envelopes.senderAccountId, b), eq(envelopes.recipientAccountId, a)),
        ),
      )
      .returning({ id: envelopes.id });
    return deleted.length;
  }

  /**
   * Account erasure (ADR-0025): the device, its keys, and every envelope the member sent or was
   * sent, then the confirmation, in one transaction.
   */
  async erase(accountId: string): Promise<{ devices: number; envelopes: number }> {
    return this.#db.transaction(async (tx) => {
      await lockAccount(tx, accountId);
      const gone = await tx
        .delete(envelopes)
        .where(
          or(eq(envelopes.senderAccountId, accountId), eq(envelopes.recipientAccountId, accountId)),
        )
        .returning({ id: envelopes.id });
      const removed = await tx
        .delete(devices)
        .where(eq(devices.accountId, accountId))
        .returning({ id: devices.id });
      await tx
        .insert(outbox)
        .values(
          outboxValues(
            createEvent(
              'account.erasure_confirmed',
              'messaging',
              { accountId, service: 'messaging' },
              { now: this.#now() },
            ),
          ),
        );
      return { devices: removed.length, envelopes: gone.length };
    });
  }
}
