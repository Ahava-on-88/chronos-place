import { randomBytes, randomUUID } from 'node:crypto';
import type { WireKey } from './service.js';

/** Synthetic key material, shaped like vodozemac's unpadded base64. Never real keys. */
const b64 = (bytes: number) => randomBytes(bytes).toString('base64').replace(/=+$/, '');
export const publicKey = () => b64(32);
export const signature = () => b64(64);
export const keyId = () => b64(8);
export const signedKey = (): WireKey => ({
  keyId: keyId(),
  publicKey: publicKey(),
  signature: signature(),
});
export const oneTimeKeys = (n: number): WireKey[] => Array.from({ length: n }, signedKey);

/** A new synthetic member's device keys. */
export const deviceKeys = () => ({ identityKey: publicKey(), signingKey: publicKey() });

export const member = () => randomUUID();
