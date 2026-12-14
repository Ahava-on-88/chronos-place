/**
 * Chat photos and voice notes (ADR-0032). Each file gets its own AES-256-GCM key and IV from
 * WebCrypto; only ciphertext is uploaded. The key, IV and the ciphertext's SHA-256 go inside the
 * end-to-end encrypted message, so only the match can open it, and a swapped file is refused.
 */
const b64 = {
  encode: (bytes: Uint8Array): string => {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  },
  decode: (text: string): Uint8Array<ArrayBuffer> =>
    Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
};

export interface FileKey {
  /** Raw AES-256 key, standard base64. */
  key: string;
  iv: string;
  /** SHA-256 of the ciphertext, standard base64. */
  sha256: string;
}

const digest = async (bytes: Uint8Array<ArrayBuffer>) =>
  b64.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));

export async function encryptFile(
  plaintext: Uint8Array<ArrayBuffer>,
): Promise<{ ciphertext: Uint8Array<ArrayBuffer>; fileKey: FileKey }> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext),
  );
  return {
    ciphertext,
    fileKey: { key: b64.encode(raw), iv: b64.encode(iv), sha256: await digest(ciphertext) },
  };
}

/** Refuses a file whose hash doesn't match what the sender put in the message. */
export async function decryptFile(
  ciphertext: Uint8Array<ArrayBuffer>,
  fileKey: FileKey,
): Promise<Uint8Array<ArrayBuffer>> {
  if ((await digest(ciphertext)) !== fileKey.sha256) throw new Error('file does not match');
  const key = await crypto.subtle.importKey('raw', b64.decode(fileKey.key), 'AES-GCM', false, [
    'decrypt',
  ]);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.decode(fileKey.iv) }, key, ciphertext),
  );
}

export { b64 as mediaBase64 };

/** "0:42", for voice note labels. */
export const clock = (seconds: number): string => {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
};
