import { and, eq, gt, inArray, isNotNull, lte } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { checkIns, trustedContacts } from './db/schema.js';

/** A check-in can be due no sooner than this, and no later than CHECK_IN_MAX_MS. */
export const CHECK_IN_MIN_MS = 15 * 60 * 1000;
export const CHECK_IN_MAX_MS = 24 * 60 * 60 * 1000;
export const ALERT_BATCH = 20;

export interface CheckIn {
  id: string;
  dueAt: Date;
  details?: string;
  alertedAt?: Date;
}

/** Who to email about a check-in: a contact who agreed. */
export interface Recipient {
  email: string;
  memberName: string;
}

export class NoConfirmedContact extends Error {}
export class CheckInAlreadyOpen extends Error {}

const OPEN = ['active', 'alerted'] as const;

const toCheckIn = (row: typeof checkIns.$inferSelect): CheckIn => ({
  id: row.id,
  dueAt: row.dueAt,
  ...(row.details ? { details: row.details } : {}),
  ...(row.alertedAt ? { alertedAt: row.alertedAt } : {}),
});

const isUniqueViolation = (err: unknown): boolean => {
  const cause = (err as { cause?: { code?: string }; code?: string } | undefined) ?? {};
  return cause.code === '23505' || cause.cause?.code === '23505';
};

/** Check-ins (TASKS M5.7). Emails are sent inside the transaction: if one fails, nothing changes. */
export class CheckInStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  async open(accountId: string): Promise<CheckIn | undefined> {
    const [row] = await this.#db
      .select()
      .from(checkIns)
      .where(and(eq(checkIns.accountId, accountId), inArray(checkIns.state, OPEN)));
    return row ? toCheckIn(row) : undefined;
  }

  /** Starts a check-in. `share` (optional) emails the plans to the contact before it's kept. */
  async start(
    accountId: string,
    input: { dueAt: Date; details?: string },
    share?: (recipient: Recipient, checkIn: CheckIn) => Promise<void>,
  ): Promise<CheckIn> {
    try {
      return await this.#db.transaction(async (tx) => {
        const [contact] = await tx
          .select({ email: trustedContacts.contactEmail, memberName: trustedContacts.memberName })
          .from(trustedContacts)
          .where(
            and(eq(trustedContacts.accountId, accountId), isNotNull(trustedContacts.confirmedAt)),
          );
        if (!contact) throw new NoConfirmedContact();
        const [row] = await tx
          .insert(checkIns)
          .values({
            accountId,
            dueAt: input.dueAt,
            details: input.details ?? null,
            createdAt: this.#now(),
          })
          .returning();
        if (!row) throw new Error('check-in not created');
        const checkIn = toCheckIn(row);
        if (share) await share(contact, checkIn);
        return checkIn;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new CheckInAlreadyOpen();
      throw err;
    }
  }

  /**
   * The member is safe. Closes the open check-in; if the contact was alerted, `allClear` emails
   * them first (when they are still the member's contact).
   */
  async safe(accountId: string, allClear: (recipient: Recipient) => Promise<void>): Promise<void> {
    const now = this.#now();
    await this.#db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: checkIns.id, state: checkIns.state })
        .from(checkIns)
        .where(and(eq(checkIns.accountId, accountId), inArray(checkIns.state, OPEN)))
        .for('update');
      if (!row) return;
      if (row.state === 'alerted') {
        const [contact] = await tx
          .select({ email: trustedContacts.contactEmail, memberName: trustedContacts.memberName })
          .from(trustedContacts)
          .where(
            and(eq(trustedContacts.accountId, accountId), isNotNull(trustedContacts.confirmedAt)),
          );
        if (contact) await allClear(contact);
      }
      await tx
        .update(checkIns)
        .set({ state: 'safe', closedAt: now })
        .where(eq(checkIns.id, row.id));
    });
  }

  /** Cancels the member's check-in if its time hasn't passed. Returns whether one was cancelled. */
  async cancel(accountId: string): Promise<boolean> {
    const now = this.#now();
    const rows = await this.#db
      .update(checkIns)
      .set({ state: 'cancelled', closedAt: now })
      .where(
        and(
          eq(checkIns.accountId, accountId),
          eq(checkIns.state, 'active'),
          gt(checkIns.dueAt, now),
        ),
      )
      .returning({ id: checkIns.id });
    return rows.length > 0;
  }

  /**
   * Handles check-ins whose time has passed: `alert` emails a contact who agreed and the check-in
   * becomes `alerted`; with no such contact it becomes `missed`. A failed email leaves the
   * check-in as it was, for the next run. Rows are claimed with SKIP LOCKED, so replicas can share
   * the work. Returns how many contacts were alerted.
   */
  async alertDue(
    alert: (recipient: Recipient, checkIn: CheckIn) => Promise<void>,
    onFailure: (err: unknown) => void,
  ): Promise<number> {
    const now = this.#now();
    return this.#db.transaction(async (tx) => {
      // Claim the rows first: FOR UPDATE OF can't name a schema-qualified table in a join.
      const due = await tx
        .select()
        .from(checkIns)
        .where(and(eq(checkIns.state, 'active'), lte(checkIns.dueAt, now)))
        .orderBy(checkIns.dueAt)
        .limit(ALERT_BATCH)
        .for('update', { skipLocked: true });
      const accountIds = due.map((row) => row.accountId);
      const contacts =
        accountIds.length === 0
          ? []
          : await tx
              .select({
                accountId: trustedContacts.accountId,
                email: trustedContacts.contactEmail,
                memberName: trustedContacts.memberName,
              })
              .from(trustedContacts)
              .where(
                and(
                  inArray(trustedContacts.accountId, accountIds),
                  isNotNull(trustedContacts.confirmedAt),
                ),
              );
      const contactOf = new Map(contacts.map((contact) => [contact.accountId, contact]));
      let alerted = 0;
      for (const row of due) {
        const contact = contactOf.get(row.accountId);
        if (!contact) {
          await tx
            .update(checkIns)
            .set({ state: 'missed', closedAt: now })
            .where(eq(checkIns.id, row.id));
          continue;
        }
        try {
          await alert({ email: contact.email, memberName: contact.memberName }, toCheckIn(row));
        } catch (err) {
          onFailure(err);
          continue;
        }
        await tx
          .update(checkIns)
          .set({ state: 'alerted', alertedAt: now })
          .where(eq(checkIns.id, row.id));
        alerted += 1;
      }
      return alerted;
    });
  }
}
