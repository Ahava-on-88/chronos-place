import type { Logger } from '@chronos/logger';
import type { PushSender } from './push/sender.js';
import type { SubscriptionStore } from './subscription-store.js';
import { TEMPLATES, type TemplateKey } from './templates.js';

/**
 * Sends one fixed template to every device of a member. Subscriptions the push service reports as
 * gone are removed. A temporary failure throws, so the event is delivered again; at-least-once
 * delivery may then repeat a push to a device that already got it, which is harmless.
 */
export class Notifier {
  readonly #store: SubscriptionStore;
  readonly #sender: PushSender;
  readonly #logger: Logger;

  constructor(store: SubscriptionStore, sender: PushSender, logger: Logger) {
    this.#store = store;
    this.#sender = sender;
    this.#logger = logger;
  }

  async notify(accountId: string, template: TemplateKey): Promise<number> {
    const message = { template, ...TEMPLATES[template] };
    let sent = 0;
    for (const subscription of await this.#store.listFor(accountId)) {
      const result = await this.#sender.send(subscription, message);
      if (result === 'gone') {
        await this.#store.remove(subscription.endpoint);
        this.#logger.info({ template }, 'expired push subscription removed');
      } else {
        sent += 1;
      }
    }
    return sent;
  }
}
