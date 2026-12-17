import { CHAT_NUDGE_CHANNEL, chatNudgeSchema } from '@chronos/contracts/chat';
import type { Logger } from '@chronos/logger';
import type { Redis } from 'ioredis';

type Listener = () => void;

/**
 * "Messages are waiting" nudges for members with an open chat socket on this replica (ADR-0029 g).
 * A nudge names the recipient only; nothing else is passed on.
 */
export class NudgeHub {
  readonly #listeners = new Map<string, Set<Listener>>();

  /** Listens for one member's nudges; returns the function that stops listening. */
  listen(accountId: string, listener: Listener): () => void {
    let set = this.#listeners.get(accountId);
    if (!set) {
      set = new Set();
      this.#listeners.set(accountId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.#listeners.delete(accountId);
    };
  }

  /** Delivers one raw channel message. Anything that is not exactly `{ accountId }` is dropped. */
  deliver(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const nudge = chatNudgeSchema.safeParse(parsed);
    if (!nudge.success) return;
    for (const listener of this.#listeners.get(nudge.data.accountId) ?? []) listener();
  }

  close(): Promise<void> {
    this.#listeners.clear();
    return Promise.resolve();
  }
}

/** The hub fed by the messaging service's Redis channel, shared by every gateway replica. */
export class RedisNudgeHub extends NudgeHub {
  readonly #redis: Redis;

  /** `redis` is a connection of its own: subscribing takes it over. */
  constructor(redis: Redis, logger: Logger) {
    super();
    this.#redis = redis;
    this.#redis.on('error', (err: unknown) => {
      logger.warn({ err }, 'chat nudge subscription error');
    });
    this.#redis.on('message', (channel: string, message: string) => {
      if (channel === CHAT_NUDGE_CHANNEL) this.deliver(message);
    });
    this.#redis.subscribe(CHAT_NUDGE_CHANNEL).catch((err: unknown) => {
      logger.error({ err }, 'chat nudges not subscribed');
    });
  }

  override async close(): Promise<void> {
    await super.close();
    this.#redis.disconnect();
  }
}
