import { z } from 'zod';

/**
 * Limits and the delivery nudge shared by the messaging service and the gateway (ADR-0029).
 * The messaging service enforces the storage limits; the gateway enforces the send rate.
 */
export const CHAT_LIMITS = {
  /** Largest ciphertext accepted, in bytes. Photos and voice notes go to storage (M4.3). */
  maxCiphertextBytes: 64 * 1024,
  /** One-time keys accepted per PublishKeys call, and the most the pool holds. */
  maxOneTimeKeys: 100,
  /** Envelopes are deleted this long after sending, delivered or not. */
  envelopeTtlDays: 30,
  /** Sends allowed per member per minute (approved 2026-11-29). */
  sendsPerMinute: 30,
  /** Envelopes per ListEnvelopes page, at most. */
  maxPageSize: 100,
  /** Envelope ids per AckEnvelopes call, at most. */
  maxAckIds: 100,
} as const;

/**
 * Redis pub/sub channel the messaging service publishes to when an envelope is stored, and every
 * gateway replica subscribes to. The payload names the recipient only: no sender, match, count or
 * content, so the WebSocket nudge can carry nothing else either.
 */
export const CHAT_NUDGE_CHANNEL = 'chronos:chat:waiting:v1';

export const chatNudgeSchema = z.strictObject({ accountId: z.uuid() });
export type ChatNudge = z.infer<typeof chatNudgeSchema>;

/**
 * The exact text (signed as UTF-8) a device signs for each of its one-time and fallback keys, so
 * peers can check a key really comes from the identity they trust and the server did not swap it.
 * The signature is the device's Ed25519 signature, unpadded base64. The kind is part of the text,
 * so a one-time key's signature can't be passed off as a fallback key's.
 */
export const signedKeyMessage = (
  kind: 'one-time' | 'fallback',
  keyId: string,
  publicKey: string,
): string => `chronos-${kind}-key/1|${keyId}|${publicKey}`;

/** Reports (ADR-0031). */
export const REPORT_LIMITS = {
  /** Messages a reporter can forward with one report. */
  maxMessages: 20,
  /** Largest sealed evidence bundle accepted, in bytes. */
  maxEvidenceBytes: 256 * 1024,
  /** Reports per member per hour (gateway). */
  perHour: 10,
} as const;

/** HPKE info string evidence is sealed under (ADR-0031 a): domain separation for this use only. */
export const REPORT_EVIDENCE_INFO = 'chronos-report-evidence/1';

/** Chat photos and voice notes (ADR-0032, approved 2026-12-01). */
export const ATTACHMENT_LIMITS = {
  /** A photo's ciphertext: the approved 10 MB, plus room for the GCM tag. */
  maxPhotoBytes: 10 * 1024 * 1024 + 1024,
  /** A voice note's ciphertext; at most 2 minutes are recorded. */
  maxVoiceBytes: 4 * 1024 * 1024,
  maxVoiceSeconds: 120,
  /** Longest side of a re-saved photo, in pixels. */
  maxPhotoPixels: 2048,
  ttlDays: 30,
  uploadLinkSeconds: 600,
  downloadLinkSeconds: 300,
} as const;
