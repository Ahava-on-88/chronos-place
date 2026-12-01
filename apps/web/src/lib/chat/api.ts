/**
 * The gateway's chat fields (ADR-0029), as the engine uses them. The GraphQL implementation sits
 * beside the Apollo client; tests use an in-memory relay.
 */
export interface SignedKey {
  keyId: string;
  publicKey: string;
  signature: string;
}

export interface KeyBundle {
  deviceId: string;
  identityKey: string;
  signingKey: string;
  oneTimeKey: SignedKey | null;
  fallbackKey: SignedKey;
}

export type EnvelopeKind = 'PRE_KEY' | 'MESSAGE';

export interface ReceivedEnvelope {
  id: string;
  matchId: string;
  senderDeviceId: string;
  kind: EnvelopeKind;
  /** Standard base64. */
  ciphertext: string;
  sentAt: string;
}

/** The recipient's device changed since keys were claimed (CHAT_DEVICE_CHANGED). */
export class DeviceChanged extends Error {
  constructor() {
    super('chat device changed');
  }
}

/** The match is gone, blocked or has no chat device yet (NOT_FOUND). */
export class ChatUnavailable extends Error {
  constructor() {
    super('chat unavailable');
  }
}

export type AttachmentKind = 'PHOTO' | 'VOICE';

export interface ChatApi {
  publishKeys(input: {
    identityKey: string;
    signingKey: string;
    fallbackKey?: SignedKey;
    oneTimeKeys: SignedKey[];
  }): Promise<{ deviceId: string; oneTimeKeyCount: number; replaced: boolean }>;
  claimKeys(matchId: string): Promise<KeyBundle>;
  send(input: {
    matchId: string;
    deviceId: string;
    recipientDeviceId: string;
    kind: EnvelopeKind;
    ciphertext: string;
    clientMessageId: string;
  }): Promise<{ id: string; sentAt: string }>;
  list(deviceId: string, after?: string): Promise<{ envelopes: ReceivedEnvelope[]; next?: string }>;
  ack(deviceId: string, envelopeIds: string[]): Promise<number>;
  /** A 10-minute link to upload one encrypted file of exactly byteLength bytes (ADR-0032). */
  createAttachmentUpload(
    matchId: string,
    kind: AttachmentKind,
    byteLength: number,
  ): Promise<{ attachmentId: string; uploadUrl: string }>;
  /** A 5-minute download link. ChatUnavailable when the file is gone (30 days, unmatch, block). */
  attachmentLink(attachmentId: string): Promise<string>;
  /** Sends the ciphertext to the storage link; the storage service never sees a key. */
  upload(url: string, ciphertext: Uint8Array<ArrayBuffer>): Promise<void>;
  download(url: string): Promise<Uint8Array<ArrayBuffer>>;
}
