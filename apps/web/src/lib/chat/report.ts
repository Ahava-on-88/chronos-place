import { REPORT_LIMITS } from '@chronos/contracts/chat';
import { z } from 'zod';
import type { ChatCrypto } from './crypto-port';
import type { ChatItem } from './engine';

/**
 * A report's evidence bundle (ADR-0031 a): the messages the reporter chose and their note, sealed
 * on this device to the moderation key. Only moderators can open it, in the M5 console.
 */
export const evidenceSchema = z.strictObject({
  v: z.literal(1),
  note: z.string().max(2_000).optional(),
  messages: z
    .array(
      z.strictObject({
        from: z.enum(['me', 'them']),
        body: z.string().max(4_000),
        sentAt: z.iso.datetime(),
      }),
    )
    .max(REPORT_LIMITS.maxMessages),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const MAX_NOTE_LENGTH = 2_000;

export function buildEvidence(chosen: readonly ChatItem[], note: string): Evidence | undefined {
  const messages = chosen
    .filter((i) => i.kind === 'message')
    .slice(0, REPORT_LIMITS.maxMessages)
    .map((m) => ({ from: m.from, body: m.body, sentAt: m.sentAt }));
  const text = note.trim();
  if (messages.length === 0 && text.length === 0) return undefined;
  return evidenceSchema.parse({ v: 1, ...(text ? { note: text } : {}), messages });
}

const b64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

/** Sealed to the key, bound to the report id; standard base64 for the gateway. */
export function sealEvidence(
  crypto: ChatCrypto,
  key: { keyId: string; publicKey: string },
  evidence: Evidence,
  reportId: string,
): { keyId: string; ciphertext: string } {
  const sealed = crypto.sealReportEvidence(
    key.publicKey,
    new TextEncoder().encode(JSON.stringify(evidence)),
    reportId,
  );
  if (sealed.length > REPORT_LIMITS.maxEvidenceBytes) throw new RangeError('evidence too large');
  return { keyId: key.keyId, ciphertext: b64(sealed) };
}
