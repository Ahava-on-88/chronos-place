import { z } from 'zod';

/**
 * What goes inside an encrypted envelope (M4.3). Versioned so photos, voice notes and disclosure
 * cards (M4.4) can join without breaking older apps: an app that doesn't know a type shows it as
 * "can't be shown in this version".
 */
export const MAX_TEXT_LENGTH = 4_000;

const text = z.strictObject({
  v: z.literal(1),
  type: z.literal('text'),
  /** The sender's message id (a UUID), also the envelope's client message id. */
  id: z.uuid(),
  body: z.string().min(1).max(MAX_TEXT_LENGTH),
  sentAt: z.iso.datetime(),
});

/**
 * A health card shared or no longer shared (M4.4). A pointer only: no health information is ever
 * in a chat message. The card itself is read through the Disclosure Service, audited, and only
 * while the grant lasts.
 */
const card = z.strictObject({
  v: z.literal(1),
  type: z.enum(['card-shared', 'card-stopped']),
  id: z.uuid(),
  sentAt: z.iso.datetime(),
});

export const payloadSchema = z.discriminatedUnion('type', [text, card]);
export type Payload = z.infer<typeof payloadSchema>;

export const encodePayload = (payload: Payload): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(payloadSchema.parse(payload)));

/** Undefined for anything that isn't a payload this version understands. */
export function decodePayload(bytes: Uint8Array): Payload | undefined {
  try {
    const result = payloadSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
