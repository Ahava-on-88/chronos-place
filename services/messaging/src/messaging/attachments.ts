import { randomBytes } from 'node:crypto';
import { ATTACHMENT_LIMITS } from '@chronos/contracts/chat';
import type { Logger } from '@chronos/logger';
import { and, eq, inArray, lte, or, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { attachments } from '../db/schema.js';
import type { MediaStorage } from './media-storage.js';
import { Refused } from './messaging.service.js';
import { MatchingUnavailable, type Relationships } from './relationships.js';

export type AttachmentKind = 'photo' | 'voice';

const MAX_BYTES: Record<AttachmentKind, number> = {
  photo: ATTACHMENT_LIMITS.maxPhotoBytes,
  voice: ATTACHMENT_LIMITS.maxVoiceBytes,
};

type Row = typeof attachments.$inferSelect;

/**
 * Encrypted chat photos and voice notes (ADR-0032). Links go only to the two members of an
 * active, unblocked match, asked of matching every time and refused when it can't answer.
 */
export class Attachments {
  readonly #db: NodePgDatabase;
  readonly #storage: MediaStorage;
  readonly #relationships: Relationships;
  readonly #logger: Logger;
  readonly #now: () => Date;
  readonly #batch: number;

  constructor(deps: {
    db: NodePgDatabase;
    storage: MediaStorage;
    relationships: Relationships;
    logger: Logger;
    now?: () => Date;
    /** Files deleted per pass; tests set it low. */
    batchSize?: number;
  }) {
    this.#db = deps.db;
    this.#storage = deps.storage;
    this.#relationships = deps.relationships;
    this.#logger = deps.logger;
    this.#now = deps.now ?? (() => new Date());
    this.#batch = deps.batchSize ?? 5_000;
  }

  async #match(a: string, b: string): Promise<string | undefined> {
    try {
      return await this.#relationships.activeMatch(a, b);
    } catch (err) {
      if (err instanceof MatchingUnavailable) throw new Refused('unavailable');
      throw err;
    }
  }

  /** Reserves an attachment and signs a PUT for exactly `byteLength` bytes. */
  async createUpload(input: {
    accountId: string;
    otherAccountId: string;
    kind: AttachmentKind;
    byteLength: number;
  }): Promise<{ id: string; uploadUrl: string; expiresAt: Date }> {
    if (input.byteLength < 1 || input.byteLength > MAX_BYTES[input.kind])
      throw new Refused('too_large');
    const matchId = await this.#match(input.accountId, input.otherAccountId);
    if (matchId === undefined) throw new Refused('not_found');
    const now = this.#now();
    const objectKey = randomBytes(24).toString('base64url');
    const [row] = await this.#db
      .insert(attachments)
      .values({
        uploaderId: input.accountId,
        recipientId: input.otherAccountId,
        matchId,
        kind: input.kind,
        byteLength: input.byteLength,
        objectKey,
        createdAt: now,
        expiresAt: new Date(now.getTime() + ATTACHMENT_LIMITS.ttlDays * 86_400_000),
      })
      .returning({ id: attachments.id });
    if (!row) throw new Error('attachment not stored');
    const seconds = ATTACHMENT_LIMITS.uploadLinkSeconds;
    return {
      id: row.id,
      uploadUrl: await this.#storage.uploadUrl(objectKey, input.byteLength, seconds),
      expiresAt: new Date(now.getTime() + seconds * 1000),
    };
  }

  /** A GET link for one of the two members while their match lasts; NOT_FOUND otherwise. */
  async link(accountId: string, attachmentId: string): Promise<{ url: string; expiresAt: Date }> {
    const [row] = await this.#db.select().from(attachments).where(eq(attachments.id, attachmentId));
    const mine = row && (row.uploaderId === accountId || row.recipientId === accountId);
    if (!row || !mine || row.expiresAt <= this.#now()) throw new Refused('not_found');
    const matchId = await this.#match(row.uploaderId, row.recipientId);
    if (matchId !== row.matchId) throw new Refused('not_found');
    if (!(await this.#storage.exists(row.objectKey, row.byteLength)))
      throw new Refused('not_found');
    const seconds = ATTACHMENT_LIMITS.downloadLinkSeconds;
    return {
      url: await this.#storage.downloadUrl(row.objectKey, seconds),
      expiresAt: new Date(this.#now().getTime() + seconds * 1000),
    };
  }

  /** Deletes the files first, then the rows, so a failed delete is retried. */
  async #remove(rows: Pick<Row, 'id' | 'objectKey'>[]): Promise<number> {
    if (rows.length === 0) return 0;
    await this.#storage.delete(rows.map((r) => r.objectKey));
    await this.#db.delete(attachments).where(
      inArray(
        attachments.id,
        rows.map((r) => r.id),
      ),
    );
    return rows.length;
  }

  /** Deletes in passes until nothing matches, so no file is left behind however many there are. */
  async #removeAll(where: SQL | undefined): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await this.#db
        .select({ id: attachments.id, objectKey: attachments.objectKey })
        .from(attachments)
        .where(where)
        .limit(this.#batch);
      total += await this.#remove(rows);
      if (rows.length < this.#batch) return total;
    }
  }

  /** 30 days after upload (ADR-0032 e). */
  async expire(): Promise<number> {
    const total = await this.#removeAll(lte(attachments.expiresAt, this.#now()));
    if (total > 0) this.#logger.info({ deleted: total }, 'expired chat files deleted');
    return total;
  }

  deleteMatch(matchId: string): Promise<number> {
    return this.#removeAll(eq(attachments.matchId, matchId));
  }

  deletePair(a: string, b: string): Promise<number> {
    return this.#removeAll(
      or(
        and(eq(attachments.uploaderId, a), eq(attachments.recipientId, b)),
        and(eq(attachments.uploaderId, b), eq(attachments.recipientId, a)),
      ),
    );
  }

  /** Account erasure: files they sent and files sent to them. */
  erase(accountId: string): Promise<number> {
    return this.#removeAll(
      or(eq(attachments.uploaderId, accountId), eq(attachments.recipientId, accountId)),
    );
  }
}
