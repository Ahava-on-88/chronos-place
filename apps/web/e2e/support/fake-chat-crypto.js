// TEST ONLY: NOT SECURE. Served by Playwright at /chat-crypto/chronos_chat_crypto.js in place of
// the real module (packages/chat-crypto, vodozemac), so the chat screens can be tested in a
// browser. It imitates Olm's behaviour where the app can tell (pre-key messages until a reply,
// one-time keys that work once, signature checks, keyed pickles, tamper detection) with a
// non-cryptographic hash. It is never part of the app build.

const enc = new TextEncoder();
const dec = new TextDecoder();
const hash = (text) => {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619) >>> 0;
    h2 = Math.imul(h2 + text.charCodeAt(i), 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
};
const rand = (n) => {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return btoa(String.fromCharCode(...bytes)).replace(/=+$/, '');
};
const tag = (key) => hash(Array.from(key).join(','));
const toBytes = (value) => enc.encode(JSON.stringify(value));
const fromBytes = (bytes) => JSON.parse(dec.decode(bytes));

class Session {
  constructor(sid, secret, pre) {
    this.sessionId = sid;
    this.secret = secret;
    this.pre = pre;
  }
  pickle(key) {
    return JSON.stringify({
      t: tag(key),
      sid: this.sessionId,
      s: this.secret,
      pre: this.pre ?? null,
    });
  }
  static fromPickle(pickled, key) {
    const p = JSON.parse(pickled);
    if (p.t !== tag(key)) throw new Error('stored state could not be opened');
    return new Session(p.sid, p.s, p.pre ?? undefined);
  }
  encrypt(plaintext) {
    const body = btoa(String.fromCharCode(...plaintext));
    const wire = {
      sid: this.sessionId,
      body,
      mac: hash(this.secret + body),
      ...(this.pre ? { pre: this.pre } : {}),
    };
    return { kind: this.pre ? 0 : 1, ciphertext: toBytes(wire) };
  }
  decrypt(kind, ciphertext) {
    let wire;
    try {
      wire = fromBytes(ciphertext);
    } catch {
      throw new Error('invalid message');
    }
    if (wire.sid !== this.sessionId || wire.mac !== hash(this.secret + wire.body))
      throw new Error('message could not be decrypted');
    this.pre = undefined;
    return Uint8Array.from(atob(wire.body), (c) => c.charCodeAt(0));
  }
  matchesPreKey(message) {
    try {
      return fromBytes(message).pre?.sid === this.sessionId;
    } catch {
      return false;
    }
  }
}

const secretFor = (a, b, otk, base) => hash([a, b].sort().join('|') + otk + base);

export class ChatAccount {
  constructor() {
    this.identityKey = rand(32);
    this.signingKey = rand(32);
    this.otks = [];
    this.fallback = undefined;
  }
  get storedOneTimeKeyCount() {
    return this.otks.length;
  }
  pickle(key) {
    return JSON.stringify({ t: tag(key), a: this });
  }
  static fromPickle(pickled, key) {
    const p = JSON.parse(pickled);
    if (p.t !== tag(key)) throw new Error('stored state could not be opened');
    return Object.assign(new ChatAccount(), p.a);
  }
  sign(message) {
    return hash(this.signingKey + message)
      .repeat(6)
      .slice(0, 86);
  }
  generateOneTimeKeys(count) {
    for (let i = 0; i < count; i += 1)
      this.otks.push({ keyId: rand(8), publicKey: rand(32), published: false });
    return this.unpublishedOneTimeKeys();
  }
  unpublishedOneTimeKeys() {
    return this.otks
      .filter((k) => !k.published)
      .map(({ keyId, publicKey }) => ({ keyId, publicKey }));
  }
  generateFallbackKey() {
    this.fallback = { keyId: rand(8), publicKey: rand(32), published: false };
    return { keyId: this.fallback.keyId, publicKey: this.fallback.publicKey };
  }
  unpublishedFallbackKey() {
    return this.fallback && !this.fallback.published
      ? { keyId: this.fallback.keyId, publicKey: this.fallback.publicKey }
      : undefined;
  }
  markKeysAsPublished() {
    for (const k of this.otks) k.published = true;
    if (this.fallback) this.fallback.published = true;
  }
  createOutboundSession(theirIdentity, theirOtk) {
    const base = rand(32);
    const sid = hash(this.identityKey + theirIdentity + theirOtk + base);
    return new Session(sid, secretFor(this.identityKey, theirIdentity, theirOtk, base), {
      identity: this.identityKey,
      otk: theirOtk,
      base,
      sid,
    });
  }
  createInboundSession(theirIdentity, message) {
    const wire = fromBytes(message);
    if (!wire.pre || wire.pre.identity !== theirIdentity)
      throw new Error('session could not be created');
    const index = this.otks.findIndex((k) => k.publicKey === wire.pre.otk);
    if (index < 0 && this.fallback?.publicKey !== wire.pre.otk)
      throw new Error('session could not be created');
    const session = new Session(
      wire.pre.sid,
      secretFor(this.identityKey, theirIdentity, wire.pre.otk, wire.pre.base),
    );
    const plaintext = session.decrypt(0, message);
    if (index >= 0) this.otks.splice(index, 1);
    let taken = session;
    return {
      plaintext,
      takeSession: () => {
        const s = taken;
        taken = undefined;
        return s;
      },
    };
  }
}

export const ChatSession = { fromPickle: (pickled, key) => Session.fromPickle(pickled, key) };

export function preKeyIdentityKey(message) {
  const wire = fromBytes(message);
  if (!wire.pre) throw new Error('invalid message');
  return wire.pre.identity;
}

export function verifySignature(signingKey, message, signature) {
  return (
    hash(signingKey + message)
      .repeat(6)
      .slice(0, 86) === signature
  );
}

export default async function init() {}

// TEST ONLY: a scramble standing in for HPKE (support/chat.spec.ts checks no plaintext leaves).
export function sealReportEvidence(publicKey, plaintext, reportId) {
  const key = hash(publicKey + reportId);
  return plaintext.map((b, i) => b ^ key.charCodeAt(i % key.length));
}

