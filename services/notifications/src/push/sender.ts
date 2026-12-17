import type { Template, TemplateKey } from '../templates.js';

/** A browser push subscription (Web Push), as the member's browser gave it. */
export interface PushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  template: TemplateKey;
  title: Template['title'];
  body: Template['body'];
}

/** "gone": the push service says the subscription no longer exists, so it should be removed. */
export type PushResult = 'sent' | 'gone';

/** Sends one push. Throws on a temporary failure, so the event is delivered again. */
export interface PushSender {
  send(subscription: PushSubscription, message: PushMessage): Promise<PushResult>;
}

/** Keeps pushes in memory and sends nothing. Development and tests only. */
export class RecordingPushSender implements PushSender {
  readonly sent: { endpoint: string; message: PushMessage }[] = [];
  readonly #gone = new Set<string>();

  /** Makes the next sends to this endpoint report "gone", as a push service does after unsubscribe. */
  expire(endpoint: string): void {
    this.#gone.add(endpoint);
  }

  send(subscription: PushSubscription, message: PushMessage): Promise<PushResult> {
    if (this.#gone.has(subscription.endpoint)) return Promise.resolve('gone');
    this.sent.push({ endpoint: subscription.endpoint, message });
    return Promise.resolve('sent');
  }
}
