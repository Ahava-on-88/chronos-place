import { createEvent } from '@chronos/contracts/events';
import type { ProcessedEvents } from '@chronos/events';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { outbox, processedEvents, pushSubscriptions } from './db/schema.js';
import { outboxValues } from './events/outbox.js';
import type { PushSubscription } from './push/sender.js';

/** Where a member's push subscriptions live. */
export interface SubscriptionStore {
  add(accountId: string, subscription: PushSubscription): Promise<void>;
  listFor(accountId: string): Promise<PushSubscription[]>;
  remove(endpoint: string): Promise<void>;
  /** Deletes every subscription of the account and queues the erasure confirmation. */
  erase(accountId: string): Promise<number>;
}

export class PgSubscriptionStore implements SubscriptionStore {
  readonly #db: NodePgDatabase;
  readonly #now: () => Date;

  constructor(db: NodePgDatabase, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  async add(accountId: string, subscription: PushSubscription): Promise<void> {
    // A browser that moves to another account takes its endpoint with it.
    await this.#db
      .insert(pushSubscriptions)
      .values({ accountId, ...subscription })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { accountId, p256dh: subscription.p256dh, auth: subscription.auth },
      });
  }

  listFor(accountId: string): Promise<PushSubscription[]> {
    return this.#db
      .select({
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.accountId, accountId));
  }

  async remove(endpoint: string): Promise<void> {
    await this.#db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  }

  erase(accountId: string): Promise<number> {
    return this.#db.transaction(async (tx) => {
      const removed = await tx
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.accountId, accountId))
        .returning({ endpoint: pushSubscriptions.endpoint });
      await tx
        .insert(outbox)
        .values(
          outboxValues(
            createEvent(
              'account.erasure_confirmed',
              'notifications',
              { accountId, service: 'notifications' },
              { now: this.#now() },
            ),
          ),
        );
      return removed.length;
    });
  }
}

/** Records handled event ids in the same transaction as the work (spec 7). */
export class PgProcessedEvents implements ProcessedEvents {
  readonly #db: NodePgDatabase;

  constructor(db: NodePgDatabase) {
    this.#db = db;
  }

  once(eventId: string, work: () => Promise<void>): Promise<boolean> {
    return this.#db.transaction(async (tx) => {
      const claimed = await tx
        .insert(processedEvents)
        .values({ eventId })
        .onConflictDoNothing()
        .returning({ eventId: processedEvents.eventId });
      if (claimed.length === 0) return false;
      await work();
      return true;
    });
  }
}
