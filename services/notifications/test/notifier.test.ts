import { createLogger } from '@chronos/logger';
import { describe, expect, it } from 'vitest';
import { Notifier } from '../src/notifier.js';
import { type PushSubscription, RecordingPushSender } from '../src/push/sender.js';
import type { SubscriptionStore } from '../src/subscription-store.js';

class MemoryStore implements SubscriptionStore {
  readonly rows = new Map<string, { accountId: string; subscription: PushSubscription }>();

  add(accountId: string, subscription: PushSubscription): Promise<void> {
    this.rows.set(subscription.endpoint, { accountId, subscription });
    return Promise.resolve();
  }
  listFor(accountId: string): Promise<PushSubscription[]> {
    return Promise.resolve(
      [...this.rows.values()].filter((r) => r.accountId === accountId).map((r) => r.subscription),
    );
  }
  remove(endpoint: string): Promise<void> {
    this.rows.delete(endpoint);
    return Promise.resolve();
  }
  erase(): Promise<number> {
    return Promise.resolve(0);
  }
}

const sub = (n: number): PushSubscription => ({
  endpoint: `https://push.example.test/${String(n)}`,
  p256dh: 'p256dh',
  auth: 'auth',
});
const logger = createLogger({ service: 'notifications', destination: { write: () => undefined } });

describe('Notifier', () => {
  it('sends the fixed template to every device of the member and no one else', async () => {
    const store = new MemoryStore();
    await store.add('a', sub(1));
    await store.add('a', sub(2));
    await store.add('b', sub(3));
    const sender = new RecordingPushSender();

    expect(await new Notifier(store, sender, logger).notify('a', 'new_match')).toBe(2);
    expect(sender.sent.map((s) => s.endpoint)).toEqual([sub(1).endpoint, sub(2).endpoint]);
    expect(sender.sent[0]?.message).toEqual({
      template: 'new_match',
      title: 'Chronos',
      body: 'You have a new match',
    });
  });

  it('removes a subscription the push service reports as gone', async () => {
    const store = new MemoryStore();
    await store.add('a', sub(1));
    await store.add('a', sub(2));
    const sender = new RecordingPushSender();
    sender.expire(sub(1).endpoint);

    expect(await new Notifier(store, sender, logger).notify('a', 'new_message')).toBe(1);
    expect([...store.rows.keys()]).toEqual([sub(2).endpoint]);
  });

  it('sends nothing to a member without devices', async () => {
    const sender = new RecordingPushSender();
    expect(await new Notifier(new MemoryStore(), sender, logger).notify('a', 'new_match')).toBe(0);
    expect(sender.sent).toEqual([]);
  });
});
