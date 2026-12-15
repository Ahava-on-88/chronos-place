import { createEvent } from '@chronos/contracts/events';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { entitlements, outbox, webhookEvents } from './db/schema.js';
import { outboxValues } from './events/outbox.js';
import { effectiveTier, type EntitlementChange, type Tier } from './revenuecat.js';

export type ApplyOutcome = 'applied' | 'unchanged' | 'duplicate' | 'stale';

export class EntitlementStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  /** The plan in force now. Members with no row are on Free. */
  async get(accountId: string): Promise<{ tier: Tier; expiresAt: Date | null }> {
    const [row] = await this.#db
      .select()
      .from(entitlements)
      .where(eq(entitlements.accountId, accountId));
    if (!row) return { tier: 'free', expiresAt: null };
    const tier = effectiveTier(row.tier, row.expiresAt, this.#now());
    return { tier, expiresAt: tier === 'free' ? null : row.expiresAt };
  }

  /**
   * Records one webhook event once. A change is applied only if it is newer than the one the row
   * reflects, and entitlement.changed goes out (through the outbox) when the plan in force changes.
   */
  apply(
    eventId: string,
    accountId: string,
    eventAt: Date,
    change: EntitlementChange | null,
  ): Promise<ApplyOutcome> {
    return this.#db.transaction(async (tx) => {
      const claimed = await tx
        .insert(webhookEvents)
        .values({ eventId })
        .onConflictDoNothing()
        .returning({ eventId: webhookEvents.eventId });
      if (claimed.length === 0) return 'duplicate';
      if (change === null) return 'unchanged';

      const now = this.#now();
      const [row] = await tx
        .select()
        .from(entitlements)
        .where(eq(entitlements.accountId, accountId))
        .for('update');
      if (row && row.sourceEventAt > eventAt) return 'stale';

      const before = row ? effectiveTier(row.tier, row.expiresAt, now) : 'free';
      const after = effectiveTier(change.tier, change.expiresAt, now);
      const values = { tier: change.tier, expiresAt: change.expiresAt, sourceEventAt: eventAt };
      await tx
        .insert(entitlements)
        .values({ accountId, ...values })
        .onConflictDoUpdate({ target: entitlements.accountId, set: { ...values, updatedAt: now } });
      if (before === after) return 'unchanged';
      await tx
        .insert(outbox)
        .values(
          outboxValues(
            createEvent('entitlement.changed', 'payments', { accountId, tier: after }, { now }),
          ),
        );
      return 'applied';
    });
  }

  /** Deletes the member's plan record and queues the erasure confirmation. */
  erase(accountId: string): Promise<void> {
    return this.#db.transaction(async (tx) => {
      await tx.delete(entitlements).where(eq(entitlements.accountId, accountId));
      await tx
        .insert(outbox)
        .values(
          outboxValues(
            createEvent(
              'account.erasure_confirmed',
              'payments',
              { accountId, service: 'payments' },
              { now: this.#now() },
            ),
          ),
        );
    });
  }
}
