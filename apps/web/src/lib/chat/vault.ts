import type { KeyValueStore } from './store';

/**
 * Encrypts everything chat keeps on the device (ADR-0028 c). A non-extractable AES-GCM key, made
 * by WebCrypto and stored as a CryptoKey object, encrypts every value; script can use it but never
 * read it out. The 32-byte Olm pickle key is one of those values.
 */
const WRAP_KEY = 'vault:wrap-key';
const PICKLE_KEY = 'vault:pickle-key';

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

const isSealed = (value: unknown): value is Sealed =>
  typeof value === 'object' && value !== null && 'iv' in value && 'data' in value;

export class ChatVault {
  readonly #store: KeyValueStore;
  readonly #subtle: SubtleCrypto;
  #key: Promise<CryptoKey> | undefined;
  #pickleKey: Promise<Uint8Array<ArrayBuffer>> | undefined;

  constructor(store: KeyValueStore, subtle: SubtleCrypto = crypto.subtle) {
    this.#store = store;
    this.#subtle = subtle;
  }

  #wrapKey(): Promise<CryptoKey> {
    this.#key ??= (async () => {
      const existing = await this.#store.get(WRAP_KEY);
      if (existing instanceof CryptoKey) return existing;
      const key = await this.#subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      await this.#store.put(WRAP_KEY, key);
      return key;
    })();
    return this.#key;
  }

  async #seal(plaintext: Uint8Array<ArrayBuffer>, aad: string): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await this.#subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) },
      await this.#wrapKey(),
      plaintext,
    );
    return { iv, data };
  }

  async #open(sealed: Sealed, aad: string): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(
      await this.#subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.iv, additionalData: new TextEncoder().encode(aad) },
        await this.#wrapKey(),
        sealed.data,
      ),
    );
  }

  /** The Olm pickle key, made once per device. */
  pickleKey(): Promise<Uint8Array<ArrayBuffer>> {
    this.#pickleKey ??= (async () => {
      const sealed = await this.#store.get(PICKLE_KEY);
      if (isSealed(sealed)) return this.#open(sealed, PICKLE_KEY);
      const key = crypto.getRandomValues(new Uint8Array(32));
      await this.#store.put(PICKLE_KEY, await this.#seal(key, PICKLE_KEY));
      return key;
    })();
    return this.#pickleKey;
  }

  /**
   * Reads a value. The storage key is bound into the encryption (AES-GCM additional data), so a
   * value moved to another key fails to open.
   */
  async get<T>(key: string): Promise<T | undefined> {
    const sealed = await this.#store.get(key);
    if (!isSealed(sealed)) return undefined;
    return JSON.parse(new TextDecoder().decode(await this.#open(sealed, key))) as T;
  }

  async put(key: string, value: unknown): Promise<void> {
    await this.#store.put(
      key,
      await this.#seal(new TextEncoder().encode(JSON.stringify(value)), key),
    );
  }

  /** Bytes (a photo or voice note), sealed as they are rather than as JSON. */
  async getBytes(key: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const sealed = await this.#store.get(key);
    return isSealed(sealed) ? this.#open(sealed, key) : undefined;
  }

  async putBytes(key: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.#store.put(key, await this.#seal(bytes, key));
  }

  delete(key: string): Promise<void> {
    return this.#store.delete(key);
  }

  keys(prefix: string): Promise<string[]> {
    return this.#store.keys(prefix);
  }

  /** Forgets every key and value on this device. */
  async destroy(): Promise<void> {
    this.#key = undefined;
    this.#pickleKey = undefined;
    await this.#store.clear();
  }
}
