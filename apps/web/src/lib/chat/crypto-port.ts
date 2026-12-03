/**
 * The chat encryption module's JavaScript API, exactly as `packages/chat-crypto` (src/wasm.rs)
 * exports it (ADR-0028). The engine depends only on this interface: the real module is the
 * WebAssembly build; tests use a stand-in that lives under test/ and never ships.
 */

export interface PublicKey {
  readonly keyId: string;
  readonly publicKey: string;
}

export interface Encrypted {
  /** Olm type: 0 pre-key, 1 message. */
  readonly kind: number;
  readonly ciphertext: Uint8Array;
}

export interface ChatSession {
  readonly sessionId: string;
  pickle(key: Uint8Array): string;
  encrypt(plaintext: Uint8Array): Encrypted;
  decrypt(kind: number, ciphertext: Uint8Array): Uint8Array;
  matchesPreKey(preKeyMessage: Uint8Array): boolean;
  free?(): void;
}

export interface Inbound {
  readonly plaintext: Uint8Array;
  takeSession(): ChatSession | undefined;
  free?(): void;
}

export interface ChatAccount {
  readonly identityKey: string;
  readonly signingKey: string;
  readonly storedOneTimeKeyCount: number;
  pickle(key: Uint8Array): string;
  sign(message: string): string;
  generateOneTimeKeys(count: number): PublicKey[];
  unpublishedOneTimeKeys(): PublicKey[];
  generateFallbackKey(): PublicKey;
  unpublishedFallbackKey(): PublicKey | undefined;
  markKeysAsPublished(): void;
  createOutboundSession(theirIdentityKey: string, theirOneTimeKey: string): ChatSession;
  createInboundSession(theirIdentityKey: string, preKeyMessage: Uint8Array): Inbound;
  free?(): void;
}

export interface ChatCrypto {
  newAccount(): ChatAccount;
  accountFromPickle(pickled: string, key: Uint8Array): ChatAccount;
  sessionFromPickle(pickled: string, key: Uint8Array): ChatSession;
  preKeyIdentityKey(preKeyMessage: Uint8Array): string;
  verifySignature(signingKey: string, message: string, signature: string): boolean;
  /** Seals a report's evidence to the moderation key, bound to the report id (ADR-0031). */
  sealReportEvidence(
    moderationPublicKey: string,
    plaintext: Uint8Array,
    reportId: string,
  ): Uint8Array;
}

/** Olm message types, as the module numbers them. */
export const OLM_PRE_KEY = 0;
export const OLM_MESSAGE = 1;
