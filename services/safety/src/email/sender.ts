/** One plain-text email to a trusted contact. Built only by messages.ts. */
export interface Email {
  to: string;
  subject: string;
  text: string;
}

/**
 * Delivers emails to trusted contacts. A failure throws, so the caller can try again; nothing about
 * the email is logged.
 */
export interface EmailSender {
  send(email: Email): Promise<void>;
}

/** Keeps emails in memory and sends nothing: tests only. */
export class RecordingEmailSender implements EmailSender {
  readonly sent: Email[] = [];

  send(email: Email): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }
}

export interface MailpitEmailSenderOptions {
  /** Mailpit's HTTP API base, e.g. http://127.0.0.1:8025 (tools/docker-compose.yml). */
  baseUrl: string;
  fetch?: typeof fetch;
}

/**
 * Local development only: delivers to the Mailpit test inbox, which keeps every message whatever
 * the address, so nothing reaches a real person. A real provider comes with its own ADR.
 */
export class MailpitEmailSender implements EmailSender {
  readonly #url: string;
  readonly #fetch: typeof fetch;

  constructor(options: MailpitEmailSenderOptions) {
    this.#url = new URL('/api/v1/send', options.baseUrl).toString();
    this.#fetch = options.fetch ?? fetch;
  }

  async send(email: Email): Promise<void> {
    const response = await this.#fetch(this.#url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        From: { Email: 'safety-check-in@chronos.local', Name: 'Safety check-in' },
        To: [{ Email: email.to }],
        Subject: email.subject,
        Text: email.text,
      }),
    });
    if (!response.ok) throw new Error('local email delivery failed');
  }
}
