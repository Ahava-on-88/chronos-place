import { CHAT_NUDGE_CHANNEL, type ChatNudge } from '@chronos/contracts/chat';
import type { Logger } from '@chronos/logger';
import { Redis } from 'ioredis';

/** Tells gateways that messages are waiting for a member (ADR-0029 g). Best effort. */
export interface Nudges {
  waiting(accountId: string): Promise<void>;
  close?(): Promise<void>;
}

/** No Redis configured: apps see new messages when they next fetch. */
export const NO_NUDGES: Nudges = { waiting: () => Promise.resolve() };

/** Publishes `{ accountId }` and nothing else to the shared nudge channel. */
export class RedisNudges implements Nudges {
  readonly #redis: Redis;
  readonly #logger: Logger;

  constructor(url: string, logger: Logger) {
    this.#redis = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 1 });
    this.#logger = logger;
    this.#redis.on('error', (err: unknown) => {
      this.#logger.warn({ err }, 'nudge connection error');
    });
  }

  async waiting(accountId: string): Promise<void> {
    const nudge: ChatNudge = { accountId };
    try {
      await this.#redis.publish(CHAT_NUDGE_CHANNEL, JSON.stringify(nudge));
    } catch (err) {
      // The message is stored either way; the app finds it on its next fetch.
      this.#logger.warn({ err }, 'nudge not sent');
    }
  }

  async close(): Promise<void> {
    await this.#redis.quit().catch(() => undefined);
  }
}
