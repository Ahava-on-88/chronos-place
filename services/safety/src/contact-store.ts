import { createHash, randomBytes } from 'node:crypto';
import { createEvent } from '@chronos/contracts/events';
import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { checkIns, invitations, outbox, trustedContacts } from './db/schema.js';
import { outboxValues } from './events/outbox.js';

/** Invitations a member may send in 24 hours: each one emails an address the member typed. */
export const INVITATIONS_PER_DAY = 5;
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Contact {
  name: string;
  email: string;
  memberName: string;
  confirmedAt?: Date;
}

export interface NewContact {
  contactName: string;
  contactEmail: string;
  memberName: string;
}

/** The invitation limit was reached; nothing was changed or sent. */
export class TooManyInvitations extends Error {}

const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** Trusted contacts (TASKS M5.7). One per member; a new one replaces the old one. */
export class ContactStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  async get(accountId: string): Promise<Contact | undefined> {
    const [row] = await this.#db
      .select()
      .from(trustedContacts)
      .where(eq(trustedContacts.accountId, accountId));
    if (!row) return undefined;
    return {
      name: row.contactName,
      email: row.contactEmail,
      memberName: row.memberName,
      ...(row.confirmedAt ? { confirmedAt: row.confirmedAt } : {}),
    };
  }

  /**
   * Sets the contact, unconfirmed, with a fresh link token, then calls `invite` with the token
   * inside the same transaction: if the email can't be sent, nothing is kept.
   */
  async set(
    accountId: string,
    contact: NewContact,
    invite: (token: string) => Promise<void>,
  ): Promise<Contact> {
    const now = this.#now();
    return this.#db.transaction(async (tx) => {
      // One member's invitations are counted one at a time.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`safety:${accountId}`}))`);
      const [sent] = await tx
        .select({ n: count() })
        .from(invitations)
        .where(
          and(
            eq(invitations.accountId, accountId),
            gt(invitations.createdAt, new Date(now.getTime() - DAY_MS)),
          ),
        );
      if ((sent?.n ?? 0) >= INVITATIONS_PER_DAY) throw new TooManyInvitations();

      const token = randomBytes(32).toString('base64url');
      const values = {
        contactName: contact.contactName,
        contactEmail: contact.contactEmail,
        memberName: contact.memberName,
        tokenHash: hashToken(token),
        tokenExpiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
        confirmedAt: null,
        createdAt: now,
      };
      await tx
        .insert(trustedContacts)
        .values({ accountId, ...values })
        .onConflictDoUpdate({ target: trustedContacts.accountId, set: values });
      await tx.insert(invitations).values({ accountId, createdAt: now });
      await invite(token);
      return {
        name: contact.contactName,
        email: contact.contactEmail,
        memberName: contact.memberName,
      };
    });
  }

  /** The contact agrees. Returns the member's name, or undefined for an unknown or expired token. */
  async confirm(token: string): Promise<string | undefined> {
    const now = this.#now();
    const [row] = await this.#db
      .update(trustedContacts)
      .set({ confirmedAt: now, tokenHash: null, tokenExpiresAt: null })
      .where(
        and(
          eq(trustedContacts.tokenHash, hashToken(token)),
          gt(trustedContacts.tokenExpiresAt, now),
        ),
      )
      .returning({ memberName: trustedContacts.memberName });
    return row?.memberName;
  }

  async remove(accountId: string): Promise<void> {
    await this.#db.delete(trustedContacts).where(eq(trustedContacts.accountId, accountId));
  }

  /** Deletes the member's contact, invitations and check-ins, and confirms with account.erasure_confirmed (ADR-0025). */
  erase(accountId: string): Promise<void> {
    return this.#db.transaction(async (tx) => {
      await tx.delete(trustedContacts).where(eq(trustedContacts.accountId, accountId));
      await tx.delete(invitations).where(eq(invitations.accountId, accountId));
      await tx.delete(checkIns).where(eq(checkIns.accountId, accountId));
      await tx
        .insert(outbox)
        .values(
          outboxValues(
            createEvent(
              'account.erasure_confirmed',
              'safety',
              { accountId, service: 'safety' },
              { now: this.#now() },
            ),
          ),
        );
    });
  }
}
