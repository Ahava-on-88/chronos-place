import type { ChatAccount, ChatCrypto, ChatSession } from './crypto-port';

/**
 * Loads the chat encryption module (packages/chat-crypto, ADR-0028) from this origin. It is built
 * with `pnpm --filter @chronos/chat-crypto build:wasm` and copied into public/chat-crypto by
 * `pnpm --filter @chronos/web chat-crypto:install`. Until it is there, chat says it isn't available.
 */
export const CHAT_CRYPTO_URL = '/chat-crypto/chronos_chat_crypto.js';

interface WasmModule {
  default: (input?: unknown) => Promise<unknown>;
  ChatAccount: { new (): ChatAccount; fromPickle(pickled: string, key: Uint8Array): ChatAccount };
  ChatSession: { fromPickle(pickled: string, key: Uint8Array): ChatSession };
  preKeyIdentityKey(message: Uint8Array): string;
  verifySignature(signingKey: string, message: string, signature: string): boolean;
  sealReportEvidence(publicKey: string, plaintext: Uint8Array, reportId: string): Uint8Array;
}

let loading: Promise<ChatCrypto> | undefined;

export function loadChatCrypto(): Promise<ChatCrypto> {
  loading ??= (async () => {
    // Must match CHAT_CRYPTO_URL; a literal, so the import is checked like any other.
    const mod = (await import(
      /* webpackIgnore: true */ '/chat-crypto/chronos_chat_crypto.js'
    )) as WasmModule;
    await mod.default();
    return {
      newAccount: () => new mod.ChatAccount(),
      accountFromPickle: (pickled, key) => mod.ChatAccount.fromPickle(pickled, key),
      sessionFromPickle: (pickled, key) => mod.ChatSession.fromPickle(pickled, key),
      preKeyIdentityKey: (message) => mod.preKeyIdentityKey(message),
      verifySignature: (signingKey, message, signature) =>
        mod.verifySignature(signingKey, message, signature),
      sealReportEvidence: (publicKey, plaintext, reportId) =>
        mod.sealReportEvidence(publicKey, plaintext, reportId),
    };
  })();
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}
