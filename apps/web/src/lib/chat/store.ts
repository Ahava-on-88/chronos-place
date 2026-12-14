/**
 * Where chat state lives on the device. Values are already encrypted by the vault before they get
 * here, except the vault's own wrapping key, which is a non-extractable CryptoKey (ADR-0028 c).
 */
export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys starting with `prefix`, in order. */
  keys(prefix: string): Promise<string[]>;
  /** Deletes everything: sign-out and erasure. */
  clear(): Promise<void>;
}

/** For tests and for browsers without IndexedDB (nothing persists). */
export class MemoryStore implements KeyValueStore {
  readonly #data = new Map<string, unknown>();

  get(key: string): Promise<unknown> {
    return Promise.resolve(this.#data.get(key));
  }
  put(key: string, value: unknown): Promise<void> {
    this.#data.set(key, value);
    return Promise.resolve();
  }
  delete(key: string): Promise<void> {
    this.#data.delete(key);
    return Promise.resolve();
  }
  keys(prefix: string): Promise<string[]> {
    return Promise.resolve([...this.#data.keys()].filter((k) => k.startsWith(prefix)).sort());
  }
  clear(): Promise<void> {
    this.#data.clear();
    return Promise.resolve();
  }
  /** Tests look at what would be written to disk. */
  raw(): ReadonlyMap<string, unknown> {
    return this.#data;
  }
}

/**
 * One database per account on this browser, so a different member signing in here never opens
 * someone else's chat (approved 2026-12-01: idle sign-out and quick exit keep it; only Sign out
 * deletes it).
 */
const dbName = (accountId: string) => `chronos-chat-v1-${accountId}`;
const STORE = 'kv';

const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(new Error('chat storage failed'));
    };
  });

/** The browser's IndexedDB, one object store of key and value. */
export class IndexedDbStore implements KeyValueStore {
  readonly #db: Promise<IDBDatabase>;

  constructor(accountId: string, factory: IDBFactory = indexedDB) {
    this.#db = new Promise((resolve, reject) => {
      const open = factory.open(dbName(accountId), 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(STORE);
      };
      open.onsuccess = () => {
        resolve(open.result);
      };
      open.onerror = () => {
        reject(new Error('chat storage unavailable'));
      };
    });
  }

  async #store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.#db).transaction(STORE, mode).objectStore(STORE);
  }

  async get(key: string): Promise<unknown> {
    return request((await this.#store('readonly')).get(key));
  }
  async put(key: string, value: unknown): Promise<void> {
    await request((await this.#store('readwrite')).put(value, key));
  }
  async delete(key: string): Promise<void> {
    await request((await this.#store('readwrite')).delete(key));
  }
  async keys(prefix: string): Promise<string[]> {
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    const keys = await request((await this.#store('readonly')).getAllKeys(range));
    return keys.map(String);
  }
  async clear(): Promise<void> {
    await request((await this.#store('readwrite')).clear());
  }
}

/** Deletes the member's whole chat database (Sign out): nothing is left to recover. */
export function deleteChatDatabase(
  accountId: string,
  factory: IDBFactory = indexedDB,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = factory.deleteDatabase(dbName(accountId));
    req.onsuccess = () => {
      resolve();
    };
    req.onerror = () => {
      reject(new Error('chat storage could not be deleted'));
    };
    req.onblocked = () => {
      resolve();
    };
  });
}
