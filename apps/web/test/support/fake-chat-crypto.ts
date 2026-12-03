/**
 * TEST ONLY. A stand-in for the chat encryption module (packages/chat-crypto) that behaves like Olm
 * where the engine can tell: pre-key messages until the other side replies, one-time keys that work
 * once, real Ed25519 signatures, pickles that need their key, and tamper detection. It is not
 * secure and never ships: it lives under test/ and uses Node's crypto. The real cryptography is
 * vodozemac's, tested in packages/chat-crypto.
 */
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import type {
  ChatAccount,
  ChatCrypto,
  ChatSession,
  Encrypted,
  Inbound,
  PublicKey,
} from '../../src/lib/chat/crypto-port';

const b64 = (bytes: Uint8Array | Buffer) =>
  Buffer.from(bytes).toString('base64').replace(/=+$/, '');
const randomKey = () => b64(randomBytes(32));
const keyId = () => b64(randomBytes(8));
const enc = (value: unknown) => new Uint8Array(Buffer.from(JSON.stringify(value)));
const dec = (bytes: Uint8Array): unknown => JSON.parse(Buffer.from(bytes).toString('utf8'));
const tag = (key: Uint8Array) => createHash('sha256').update(key).digest('hex').slice(0, 16);

interface Pre {
  identity: string;
  otk: string;
  base: string;
  sid: string;
}
interface Wire {
  pre?: Pre;
  sid: string;
  body: string;
  mac: string;
}

class FakeSession implements ChatSession {
  constructor(
    readonly sessionId: string,
    private readonly secret: string,
    private pre: Pre | undefined,
  ) {}

  static secretFor(a: string, b: string, otk: string, base: string) {
    return createHash('sha256')
      .update([a, b].sort().join('|'))
      .update(otk)
      .update(base)
      .digest('hex');
  }

  #mac(body: string) {
    return createHmac('sha256', this.secret).update(body).digest('hex');
  }

  pickle(key: Uint8Array): string {
    return JSON.stringify({
      t: tag(key),
      sid: this.sessionId,
      s: this.secret,
      pre: this.pre ?? null,
    });
  }

  encrypt(plaintext: Uint8Array): Encrypted {
    const body = b64(plaintext);
    const wire: Wire = {
      sid: this.sessionId,
      body,
      mac: this.#mac(body),
      ...(this.pre ? { pre: this.pre } : {}),
    };
    return { kind: this.pre ? 0 : 1, ciphertext: enc(wire) };
  }

  decrypt(kind: number, ciphertext: Uint8Array): Uint8Array {
    let wire: Wire;
    try {
      wire = dec(ciphertext) as Wire;
    } catch {
      throw new Error('invalid message');
    }
    if (kind !== 0 && kind !== 1) throw new Error('invalid message');
    if (wire.sid !== this.sessionId || wire.mac !== this.#mac(wire.body))
      throw new Error('message could not be decrypted');
    // Like Olm: once the other side's message arrives, we stop sending pre-key messages.
    this.pre = undefined;
    return new Uint8Array(Buffer.from(wire.body, 'base64'));
  }

  matchesPreKey(message: Uint8Array): boolean {
    try {
      return (dec(message) as Wire).pre?.sid === this.sessionId;
    } catch {
      return false;
    }
  }
}

class FakeAccount implements ChatAccount {
  identityKey = randomKey();
  #private = generateKeyPairSync('ed25519').privateKey;
  signingKey = b64(
    createPublicKey(this.#private).export({ format: 'der', type: 'spki' }).subarray(-32),
  );
  #otks = new Map<string, { publicKey: string; published: boolean }>();
  #fallback: { keyId: string; publicKey: string; published: boolean } | undefined;

  get storedOneTimeKeyCount() {
    return this.#otks.size;
  }

  pickle(key: Uint8Array): string {
    return JSON.stringify({
      t: tag(key),
      identityKey: this.identityKey,
      signing: this.#private.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      otks: [...this.#otks],
      fallback: this.#fallback ?? null,
    });
  }

  static fromPickle(pickled: string, key: Uint8Array): FakeAccount {
    const p = JSON.parse(pickled) as {
      t: string;
      identityKey: string;
      signing: string;
      otks: [string, { publicKey: string; published: boolean }][];
      fallback: { keyId: string; publicKey: string; published: boolean } | null;
    };
    if (p.t !== tag(key)) throw new Error('stored state could not be opened');
    const account = new FakeAccount();
    account.identityKey = p.identityKey;
    account.#private = createPrivateKey({
      key: Buffer.from(p.signing, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    account.signingKey = b64(
      createPublicKey(account.#private).export({ format: 'der', type: 'spki' }).subarray(-32),
    );
    account.#otks = new Map(p.otks);
    account.#fallback = p.fallback ?? undefined;
    return account;
  }

  sign(message: string): string {
    return b64(sign(null, Buffer.from(message), this.#private));
  }

  generateOneTimeKeys(count: number): PublicKey[] {
    for (let i = 0; i < count; i += 1)
      this.#otks.set(keyId(), { publicKey: randomKey(), published: false });
    return this.unpublishedOneTimeKeys();
  }

  unpublishedOneTimeKeys(): PublicKey[] {
    return [...this.#otks]
      .filter(([, k]) => !k.published)
      .map(([id, k]) => ({ keyId: id, publicKey: k.publicKey }));
  }

  generateFallbackKey(): PublicKey {
    this.#fallback = { keyId: keyId(), publicKey: randomKey(), published: false };
    return { keyId: this.#fallback.keyId, publicKey: this.#fallback.publicKey };
  }

  unpublishedFallbackKey(): PublicKey | undefined {
    return this.#fallback && !this.#fallback.published
      ? { keyId: this.#fallback.keyId, publicKey: this.#fallback.publicKey }
      : undefined;
  }

  markKeysAsPublished(): void {
    for (const k of this.#otks.values()) k.published = true;
    if (this.#fallback) this.#fallback.published = true;
  }

  createOutboundSession(theirIdentityKey: string, theirOneTimeKey: string): ChatSession {
    const base = randomKey();
    const sid = createHash('sha256')
      .update(this.identityKey + theirIdentityKey + theirOneTimeKey + base)
      .digest('hex');
    return new FakeSession(
      sid,
      FakeSession.secretFor(this.identityKey, theirIdentityKey, theirOneTimeKey, base),
      {
        identity: this.identityKey,
        otk: theirOneTimeKey,
        base,
        sid,
      },
    );
  }

  createInboundSession(theirIdentityKey: string, preKeyMessage: Uint8Array): Inbound {
    const wire = dec(preKeyMessage) as Wire;
    if (!wire.pre || wire.pre.identity !== theirIdentityKey)
      throw new Error('session could not be created');
    const otkEntry = [...this.#otks].find(([, k]) => k.publicKey === wire.pre?.otk);
    const viaFallback = this.#fallback?.publicKey === wire.pre.otk;
    if (!otkEntry && !viaFallback) throw new Error('session could not be created');
    const session = new FakeSession(
      wire.pre.sid,
      FakeSession.secretFor(this.identityKey, theirIdentityKey, wire.pre.otk, wire.pre.base),
      undefined,
    );
    const plaintext = session.decrypt(0, preKeyMessage);
    if (otkEntry) this.#otks.delete(otkEntry[0]);
    let taken: ChatSession | undefined = session;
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

const rawEd25519 = (key: string) =>
  createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(key, 'base64'),
    ]),
    format: 'der',
    type: 'spki',
  });

export const fakeChatCrypto: ChatCrypto = {
  newAccount: () => new FakeAccount(),
  accountFromPickle: (pickled, key) => FakeAccount.fromPickle(pickled, key),
  sessionFromPickle: (pickled, key) => {
    const p = JSON.parse(pickled) as { t: string; sid: string; s: string; pre: Pre | null };
    if (p.t !== tag(key)) throw new Error('stored state could not be opened');
    return new FakeSession(p.sid, p.s, p.pre ?? undefined);
  },
  preKeyIdentityKey: (message) => {
    const wire = dec(message) as Wire;
    if (!wire.pre) throw new Error('invalid message');
    return wire.pre.identity;
  },
  // TEST ONLY: a reversible scramble standing in for HPKE, so tests can see the bytes aren't plain.
  sealReportEvidence: (publicKey, plaintext, reportId) => {
    const key = createHash('sha256')
      .update(publicKey + reportId)
      .digest();
    return new Uint8Array(plaintext.map((b, i) => b ^ (key[i % key.length] ?? 0)));
  },
  verifySignature: (signingKey, message, signature) => {
    try {
      return verify(
        null,
        Buffer.from(message),
        rawEd25519(signingKey),
        Buffer.from(signature, 'base64'),
      );
    } catch {
      return false;
    }
  },
};
