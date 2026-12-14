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

const b64 = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const file = {
  v: z.literal(1),
  id: z.uuid(),
  sentAt: z.iso.datetime(),
  attachmentId: z.uuid(),
  /** AES-256-GCM key, IV and ciphertext hash (ADR-0032 a). */
  key: b64(44),
  iv: b64(16),
  sha256: b64(44),
};
/** A photo (M4.3 media): re-saved as JPEG on the sender's device, metadata removed. */
const photo = z.strictObject({
  ...file,
  type: z.literal('photo'),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
});
/** A voice note: at most 2 minutes. */
const voice = z.strictObject({
  ...file,
  type: z.literal('voice'),
  seconds: z.number().min(0).max(121),
  mime: z
    .string()
    .regex(/^audio\/[a-z0-9.+-]+(;\s*codecs=[a-z0-9.,"]+)?$/i)
    .max(60),
});

export const payloadSchema = z.discriminatedUnion('type', [text, card, photo, voice]);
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
