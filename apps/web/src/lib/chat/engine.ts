import { ATTACHMENT_LIMITS, signedKeyMessage } from '@chronos/contracts/chat';
import {
  type AttachmentKind,
  type ChatApi,
  ChatUnavailable,
  DeviceChanged,
  type KeyBundle,
  type ReceivedEnvelope,
  type SignedKey,
} from './api';
import {
  type ChatAccount,
  type ChatCrypto,
  type ChatSession,
  OLM_MESSAGE,
  OLM_PRE_KEY,
} from './crypto-port';
import { decryptFile, encryptFile, type FileKey } from './media';
import { decodePayload, encodePayload, MAX_TEXT_LENGTH, type Payload } from './message';
import type { ChatVault } from './vault';
import { normalizeWords } from './filters';

const HIDDEN_WORDS_KEY = 'settings:hidden-words';

/** One-time keys kept on the server: top up below the low mark, back to the target. */
export const ONE_TIME_KEYS_TARGET = 50;
export const ONE_TIME_KEYS_LOW = 20;
/** Sessions kept per match, newest first: a resent first message can still be read. */
const SESSIONS_KEPT = 3;

export type ChatItem =
  | {
      kind: 'message';
      id: string;
      from: 'me' | 'them';
      body: string;
      sentAt: string;
      status: 'sending' | 'sent' | 'failed' | 'received';
    }
  /** A health card shared or no longer shared (M4.4): a pointer, never health information. */
  | {
      kind: 'card';
      id: string;
      from: 'me' | 'them';
      shared: boolean;
      sentAt: string;
      status: 'sending' | 'sent' | 'failed' | 'received';
    }
  /**
   * A photo or voice note (ADR-0032). The bytes are kept apart, under `file:`; a received one is
   * downloaded when first shown. `file` (key, IV, hash) is only on received items.
   */
  | (FileItem & { kind: 'photo'; width: number; height: number })
  | (FileItem & { kind: 'voice'; seconds: number; mime: string })
  /** The match's chat security changed (approved 2026-12-01: a notice, no confirmation). */
  | { kind: 'security-changed'; id: string; sentAt: string }
  /** A message this device could not open, or one from a newer app version. */
  | { kind: 'unreadable'; id: string; sentAt: string }
  | { kind: 'unsupported'; id: string; sentAt: string };

interface FileItem {
  id: string;
  from: 'me' | 'them';
  sentAt: string;
  status: 'sending' | 'sent' | 'failed' | 'received';
  attachmentId?: string;
  file?: FileKey;
}

export type FileChatItem = Extract<ChatItem, { kind: 'photo' | 'voice' }>;
type SentItem = Extract<ChatItem, { kind: 'message' | 'card' | 'photo' | 'voice' }>;

/** What `fileOf` gives back: the bytes, or why they can't be shown. */
export type FileResult = { bytes: Uint8Array<ArrayBuffer> } | 'gone' | 'failed';

export interface PhotoFile {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

export interface VoiceFile {
  bytes: Uint8Array<ArrayBuffer>;
  seconds: number;
  mime: string;
}

/** AES-GCM adds a 16-byte tag. */
const GCM_TAG = 16;

interface AccountRecord {
  pickle: string;
  deviceId?: string;
}

interface PeerRecord {
  deviceId: string;
  identityKey: string;
  /** Known once keys were claimed; a first message from them doesn't carry it. */
  signingKey?: string;
  /** Session pickles, newest first. */
  sessions: string[];
}

export interface ChatEngineOptions {
  api: ChatApi;
  crypto: ChatCrypto;
  vault: ChatVault;
  /**
   * Runs work with exclusive access to the chat state, across tabs (Web Locks in the browser): two
   * tabs advancing the same ratchet would break the session.
   */
  lock?: <T>(work: () => Promise<T>) => Promise<T>;
  now?: () => Date;
  newId?: () => string;
  /** Called after anything changes, with the matches whose chats changed. */
  onChange?: (matchIds: ReadonlySet<string>) => void;
}

const b64 = {
  encode: (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)),
  decode: (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
};

/** A process-wide queue, used where Web Locks aren't available. */
function localLock(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>) => {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** Web Locks when the browser has them (every current one), so tabs take turns. */
export function browserLock(): <T>(work: () => Promise<T>) => Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) return localLock();
  return <T>(work: () => Promise<T>) => locks.request('chronos-chat', work) as Promise<T>;
}

const messageKey = (matchId: string, sentAt: string, id: string) =>
  `msg:${matchId}:${sentAt}:${id}`;
const fileKey = (matchId: string, id: string) => `file:${matchId}:${id}`;

/**
 * The chat engine (M4.3, ADR-0028, ADR-0029): keeps the device's Olm account and sessions, sends
 * and receives envelopes, and keeps the history, all encrypted on the device. The server sees only
 * ciphertext. Nothing here logs content, keys or plaintext.
 */
export class ChatEngine {
  readonly #api: ChatApi;
  readonly #crypto: ChatCrypto;
  readonly #vault: ChatVault;
  readonly #lock: <T>(work: () => Promise<T>) => Promise<T>;
  readonly #now: () => Date;
  readonly #newId: () => string;
  readonly #onChange: ((matchIds: ReadonlySet<string>) => void) | undefined;

  constructor(options: ChatEngineOptions) {
    this.#api = options.api;
    this.#crypto = options.crypto;
    this.#vault = options.vault;
    this.#lock = options.lock ?? localLock();
    this.#now = options.now ?? (() => new Date());
    this.#newId = options.newId ?? (() => crypto.randomUUID());
    this.#onChange = options.onChange;
  }

  // ---- account and keys ------------------------------------------------------------------------

  async #loadAccount(): Promise<{ account: ChatAccount; record: AccountRecord }> {
    const key = await this.#vault.pickleKey();
    const record = await this.#vault.get<AccountRecord>('account');
    if (record) return { account: this.#crypto.accountFromPickle(record.pickle, key), record };
    const account = this.#crypto.newAccount();
    const created: AccountRecord = { pickle: account.pickle(key) };
    // Saved before anything is published, so every published key has its private half here.
    await this.#vault.put('account', created);
    return { account, record: created };
  }

  async #saveAccount(account: ChatAccount, record: AccountRecord): Promise<void> {
    record.pickle = account.pickle(await this.#vault.pickleKey());
    await this.#vault.put('account', record);
  }

  #signed(
    account: ChatAccount,
    kind: 'one-time' | 'fallback',
    key: { keyId: string; publicKey: string },
  ): SignedKey {
    return {
      keyId: key.keyId,
      publicKey: key.publicKey,
      signature: account.sign(signedKeyMessage(kind, key.keyId, key.publicKey)),
    };
  }

  /** Publishes the device the first time, and tops up one-time keys when the server runs low. */
  async #publish(
    account: ChatAccount,
    record: AccountRecord,
    serverCount?: number,
  ): Promise<string> {
    const first = record.deviceId === undefined;
    if (!first && serverCount !== undefined && serverCount >= ONE_TIME_KEYS_LOW)
      return record.deviceId as string;
    if (first && !account.unpublishedFallbackKey()) account.generateFallbackKey();
    const wanted = ONE_TIME_KEYS_TARGET - (first ? 0 : (serverCount ?? 0));
    if (account.unpublishedOneTimeKeys().length < wanted)
      account.generateOneTimeKeys(wanted - account.unpublishedOneTimeKeys().length);
    await this.#saveAccount(account, record);
    const fallback = account.unpublishedFallbackKey();
    const result = await this.#api.publishKeys({
      identityKey: account.identityKey,
      signingKey: account.signingKey,
      ...(fallback ? { fallbackKey: this.#signed(account, 'fallback', fallback) } : {}),
      oneTimeKeys: account
        .unpublishedOneTimeKeys()
        .map((k) => this.#signed(account, 'one-time', k)),
    });
    account.markKeysAsPublished();
    record.deviceId = result.deviceId;
    await this.#saveAccount(account, record);
    return result.deviceId;
  }

  /** Makes sure this device is published. Returns its device id. */
  ready(): Promise<string> {
    return this.#lock(async () => {
      const { account, record } = await this.#loadAccount();
      try {
        return record.deviceId ?? (await this.#publish(account, record));
      } finally {
        account.free?.();
      }
    });
  }

  // ---- sessions --------------------------------------------------------------------------------

  async #peer(matchId: string): Promise<PeerRecord | undefined> {
    return this.#vault.get<PeerRecord>(`peer:${matchId}`);
  }

  async #savePeer(matchId: string, peer: PeerRecord): Promise<void> {
    peer.sessions = peer.sessions.slice(0, SESSIONS_KEPT);
    await this.#vault.put(`peer:${matchId}`, peer);
  }

  async #notice(
    matchId: string,
    kind: 'security-changed' | 'unreadable' | 'unsupported',
    at: string,
  ) {
    const id = this.#newId();
    await this.#vault.put(messageKey(matchId, at, id), { kind, id, sentAt: at } satisfies ChatItem);
  }

  /** Verifies the bundle's signatures before anything is built on it (ADR-0029 b). */
  #verify(bundle: KeyBundle): void {
    const keys: ['one-time' | 'fallback', SignedKey][] = [['fallback', bundle.fallbackKey]];
    if (bundle.oneTimeKey) keys.push(['one-time', bundle.oneTimeKey]);
    for (const [kind, key] of keys) {
      const ok = this.#crypto.verifySignature(
        bundle.signingKey,
        signedKeyMessage(kind, key.keyId, key.publicKey),
        key.signature,
      );
      if (!ok) throw new ChatUnavailable();
    }
  }

  /** A new outbound session from freshly claimed keys, noting a security change. */
  async #startSession(account: ChatAccount, matchId: string, previous: PeerRecord | undefined) {
    const bundle = await this.#api.claimKeys(matchId);
    this.#verify(bundle);
    // Just before the message that found the change, so it reads in order.
    if (previous && previous.identityKey !== bundle.identityKey)
      await this.#notice(
        matchId,
        'security-changed',
        new Date(this.#now().getTime() - 1).toISOString(),
      );
    const session = account.createOutboundSession(
      bundle.identityKey,
      (bundle.oneTimeKey ?? bundle.fallbackKey).publicKey,
    );
    const peer: PeerRecord = {
      deviceId: bundle.deviceId,
      identityKey: bundle.identityKey,
      signingKey: bundle.signingKey,
      sessions: previous?.identityKey === bundle.identityKey ? previous.sessions : [],
    };
    return { session, peer };
  }

  // ---- sending ---------------------------------------------------------------------------------

  /** Encrypts and sends one text message, keeping it in the history either way. */
  send(matchId: string, body: string): Promise<ChatItem> {
    const text = body.trim();
    if (text.length === 0 || text.length > MAX_TEXT_LENGTH)
      return Promise.reject(new RangeError('message length'));
    return this.#deliver(
      matchId,
      (id, sentAt) => ({ kind: 'message', id, from: 'me', body: text, sentAt, status: 'sending' }),
      (id, sentAt) => ({ v: 1, type: 'text', id, body: text, sentAt }),
    );
  }

  /**
   * Tells the match the member shared, or stopped sharing, their health card (M4.4). Call after
   * the Disclosure Service has granted or revoked: this message is only a pointer.
   */
  sendCard(matchId: string, shared: boolean): Promise<ChatItem> {
    return this.#deliver(
      matchId,
      (id, sentAt) => ({ kind: 'card', id, from: 'me', shared, sentAt, status: 'sending' }),
      (id, sentAt) => ({ v: 1, type: shared ? 'card-shared' : 'card-stopped', id, sentAt }),
    );
  }

  /** Sends a photo (already re-saved without metadata by the caller) or a voice note. */
  sendPhoto(matchId: string, photo: PhotoFile): Promise<ChatItem> {
    const { width, height } = photo;
    return this.#sendFile(
      matchId,
      'PHOTO',
      photo.bytes,
      (id, sentAt) => ({ kind: 'photo', id, from: 'me', sentAt, status: 'sending', width, height }),
      (id, sentAt, file) => ({ v: 1, type: 'photo', id, sentAt, ...file, width, height }),
    );
  }

  sendVoice(matchId: string, voice: VoiceFile): Promise<ChatItem> {
    const seconds = Math.min(voice.seconds, ATTACHMENT_LIMITS.maxVoiceSeconds);
    const { mime } = voice;
    return this.#sendFile(
      matchId,
      'VOICE',
      voice.bytes,
      (id, sentAt) => ({ kind: 'voice', id, from: 'me', sentAt, status: 'sending', seconds, mime }),
      (id, sentAt, file) => ({ v: 1, type: 'voice', id, sentAt, ...file, seconds, mime }),
    );
  }

  /**
   * Shows the item at once as sending, encrypts and uploads the file outside the chat lock (so
   * messages keep arriving), then sends the message carrying its key.
   */
  async #sendFile(
    matchId: string,
    kind: AttachmentKind,
    bytes: Uint8Array<ArrayBuffer>,
    itemFor: (id: string, sentAt: string) => FileChatItem,
    payloadFor: (id: string, sentAt: string, file: FileKey & { attachmentId: string }) => Payload,
  ): Promise<ChatItem> {
    const max =
      kind === 'PHOTO' ? ATTACHMENT_LIMITS.maxPhotoBytes : ATTACHMENT_LIMITS.maxVoiceBytes;
    if (bytes.byteLength === 0 || bytes.byteLength + GCM_TAG > max)
      throw new RangeError('file size');
    const id = this.#newId();
    const sentAt = this.#now().toISOString();
    const key = messageKey(matchId, sentAt, id);
    const item = itemFor(id, sentAt);
    await this.#lock(async () => {
      await this.#vault.putBytes(fileKey(matchId, id), bytes);
      await this.#vault.put(key, item);
    });
    this.#onChange?.(new Set([matchId]));
    let attachment: FileKey & { attachmentId: string };
    try {
      const { ciphertext, fileKey: file } = await encryptFile(bytes);
      const upload = await this.#api.createAttachmentUpload(matchId, kind, ciphertext.byteLength);
      await this.#api.upload(upload.uploadUrl, ciphertext);
      attachment = { ...file, attachmentId: upload.attachmentId };
    } catch (error) {
      await this.#lock(() =>
        this.#vault.put(key, { ...item, status: 'failed' } satisfies ChatItem),
      );
      this.#onChange?.(new Set([matchId]));
      throw error;
    }
    return this.#deliver(
      matchId,
      () => ({ ...item, attachmentId: attachment.attachmentId }),
      (i, at) => payloadFor(i, at, attachment),
      { id, sentAt },
    );
  }

  /**
   * A photo's or voice note's bytes: from this device, or downloaded, checked against the hash in
   * the message, decrypted and kept. 'gone' once the server has deleted it.
   */
  async fileOf(matchId: string, item: FileChatItem): Promise<FileResult> {
    const stored = await this.#vault.getBytes(fileKey(matchId, item.id));
    if (stored) return { bytes: stored };
    if (!item.attachmentId || !item.file) return 'failed';
    try {
      const url = await this.#api.attachmentLink(item.attachmentId);
      const bytes = await decryptFile(await this.#api.download(url), item.file);
      await this.#vault.putBytes(fileKey(matchId, item.id), bytes);
      return { bytes };
    } catch (error) {
      return error instanceof ChatUnavailable ? 'gone' : 'failed';
    }
  }

  #deliver(
    matchId: string,
    itemFor: (id: string, sentAt: string) => SentItem,
    payloadFor: (id: string, sentAt: string) => Payload,
    fixed?: { id: string; sentAt: string },
  ): Promise<ChatItem> {
    return this.#lock(async () => {
      const { account, record } = await this.#loadAccount();
      const deviceId = record.deviceId ?? (await this.#publish(account, record));
      const id = fixed?.id ?? this.#newId();
      const sentAt = fixed?.sentAt ?? this.#now().toISOString();
      const key = messageKey(matchId, sentAt, id);
      const item = itemFor(id, sentAt);
      await this.#vault.put(key, item);
      const pickleKey = await this.#vault.pickleKey();
      let serverSentAt: string | undefined;
      try {
        for (let attempt = 0; ; attempt += 1) {
          let peer = await this.#peer(matchId);
          let session: ChatSession;
          const current = attempt === 0 ? peer?.sessions[0] : undefined;
          if (peer && current) {
            session = this.#crypto.sessionFromPickle(current, pickleKey);
          } else {
            ({ session, peer } = await this.#startSession(account, matchId, peer));
          }
          const encrypted = session.encrypt(encodePayload(payloadFor(id, sentAt)));
          // The ratchet moved: keep its new state before anything goes over the network.
          peer.sessions = [
            session.pickle(pickleKey),
            ...peer.sessions.filter((p) => p !== current),
          ];
          await this.#savePeer(matchId, peer);
          session.free?.();
          try {
            serverSentAt = (
              await this.#api.send({
                matchId,
                deviceId,
                recipientDeviceId: peer.deviceId,
                kind: encrypted.kind === OLM_PRE_KEY ? 'PRE_KEY' : 'MESSAGE',
                ciphertext: b64.encode(encrypted.ciphertext),
                clientMessageId: id,
              })
            ).sentAt;
            break;
          } catch (error) {
            // Their device changed: claim the new one's keys and try once more.
            if (error instanceof DeviceChanged && attempt === 0) continue;
            throw error;
          }
        }
        // Filed under the server's time, like received messages, so both sides read in one order.
        const at = serverSentAt;
        const sent: ChatItem = { ...item, sentAt: at, status: 'sent' };
        await this.#vault.delete(key);
        await this.#vault.put(messageKey(matchId, at, id), sent);
        return sent;
      } catch (error) {
        await this.#vault.put(key, { ...item, status: 'failed' } satisfies ChatItem);
        throw error;
      } finally {
        account.free?.();
        this.#onChange?.(new Set([matchId]));
      }
    });
  }

  // ---- receiving -------------------------------------------------------------------------------

  /**
   * Decrypts one envelope into the history. Returns the match it changed. Never throws for a bad
   * envelope: it becomes an "unreadable" item and is acknowledged, so it can't block the inbox.
   */
  async #receive(
    account: ChatAccount,
    record: AccountRecord,
    envelope: ReceivedEnvelope,
  ): Promise<void> {
    const pickleKey = await this.#vault.pickleKey();
    const bytes = b64.decode(envelope.ciphertext);
    const kind = envelope.kind === 'PRE_KEY' ? OLM_PRE_KEY : OLM_MESSAGE;
    const peer = await this.#peer(envelope.matchId);
    let plaintext: Uint8Array | undefined;
    let used: string | undefined;
    let session: ChatSession | undefined;

    for (const pickled of peer?.sessions ?? []) {
      const candidate = this.#crypto.sessionFromPickle(pickled, pickleKey);
      if (kind === OLM_PRE_KEY && !candidate.matchesPreKey(bytes)) {
        candidate.free?.();
        continue;
      }
      try {
        plaintext = candidate.decrypt(kind, bytes);
        used = pickled;
        session = candidate;
        break;
      } catch {
        candidate.free?.();
      }
    }

    let next: PeerRecord | undefined = peer;
    if (plaintext === undefined && kind === OLM_PRE_KEY) {
      try {
        const theirs = this.#crypto.preKeyIdentityKey(bytes);
        // Trust on first use; a different key from a known match is a security change (approved:
        // a notice, and the chat carries on).
        if (peer && peer.identityKey !== theirs)
          await this.#notice(
            envelope.matchId,
            'security-changed',
            new Date(new Date(envelope.sentAt).getTime() - 1).toISOString(),
          );
        const inbound = account.createInboundSession(theirs, bytes);
        session = inbound.takeSession();
        plaintext = inbound.plaintext;
        inbound.free?.();
        // The one-time key is spent: keep the account without it.
        await this.#saveAccount(account, record);
        next = {
          deviceId: envelope.senderDeviceId,
          identityKey: theirs,
          ...(peer?.identityKey === theirs && peer.signingKey
            ? { signingKey: peer.signingKey }
            : {}),
          sessions: peer?.identityKey === theirs ? peer.sessions : [],
        };
      } catch {
        plaintext = undefined;
      }
    }

    if (plaintext === undefined || session === undefined || next === undefined) {
      await this.#notice(envelope.matchId, 'unreadable', envelope.sentAt);
      return;
    }
    next.sessions = [session.pickle(pickleKey), ...next.sessions.filter((p) => p !== used)];
    if (envelope.kind === 'MESSAGE') next.deviceId = envelope.senderDeviceId;
    session.free?.();
    await this.#savePeer(envelope.matchId, next);

    const payload = decodePayload(plaintext);
    if (!payload) {
      await this.#notice(envelope.matchId, 'unsupported', envelope.sentAt);
      return;
    }
    // The same message twice (an ack that didn't reach the server) is kept once.
    if (await this.#vault.get(`seen:${payload.id}`)) return;
    await this.#vault.put(`seen:${payload.id}`, true);
    const base = {
      id: payload.id,
      from: 'them',
      sentAt: envelope.sentAt,
      status: 'received',
    } as const;
    let received: ChatItem;
    if (payload.type === 'text') received = { ...base, kind: 'message', body: payload.body };
    else if (payload.type === 'photo' || payload.type === 'voice') {
      const { attachmentId, key, iv, sha256 } = payload;
      const file = { ...base, attachmentId, file: { key, iv, sha256 } };
      received =
        payload.type === 'photo'
          ? { ...file, kind: 'photo', width: payload.width, height: payload.height }
          : { ...file, kind: 'voice', seconds: payload.seconds, mime: payload.mime };
    } else received = { ...base, kind: 'card', shared: payload.type === 'card-shared' };
    await this.#vault.put(messageKey(envelope.matchId, envelope.sentAt, payload.id), received);
  }

  /** Fetches, decrypts, stores and acknowledges everything waiting. Returns the matches changed. */
  sync(): Promise<ReadonlySet<string>> {
    return this.#lock(async () => {
      const { account, record } = await this.#loadAccount();
      const changed = new Set<string>();
      try {
        const deviceId = record.deviceId ?? (await this.#publish(account, record));
        let after: string | undefined;
        for (;;) {
          const page = await this.#api.list(deviceId, after);
          for (const envelope of page.envelopes) {
            await this.#receive(account, record, envelope);
            changed.add(envelope.matchId);
          }
          if (page.envelopes.length > 0)
            await this.#api.ack(
              deviceId,
              page.envelopes.map((e) => e.id),
            );
          if (!page.next) break;
          after = page.next;
        }
        // Sessions started by others used up one-time keys: top up when few are left.
        if (account.storedOneTimeKeyCount < ONE_TIME_KEYS_LOW)
          await this.#publish(account, record, account.storedOneTimeKeyCount);
      } finally {
        account.free?.();
      }
      if (changed.size > 0) this.#onChange?.(changed);
      return changed;
    });
  }

  /** "Try again" on a message that wasn't sent: removes it and sends its text as a new message. */
  async retry(matchId: string, itemId: string): Promise<ChatItem> {
    for (const key of await this.#vault.keys(`msg:${matchId}:`)) {
      const item = await this.#vault.get<ChatItem>(key);
      if (item?.kind === 'message' && item.id === itemId && item.status === 'failed') {
        await this.#vault.delete(key);
        return this.send(matchId, item.body);
      }
      if (item?.kind === 'card' && item.id === itemId && item.status === 'failed') {
        await this.#vault.delete(key);
        return this.sendCard(matchId, item.shared);
      }
      if ((item?.kind === 'photo' || item?.kind === 'voice') && item.id === itemId) {
        if (item.status !== 'failed') break;
        const bytes = await this.#vault.getBytes(fileKey(matchId, item.id));
        if (!bytes) break;
        await this.#vault.delete(key);
        await this.#vault.delete(fileKey(matchId, item.id));
        return item.kind === 'photo'
          ? this.sendPhoto(matchId, { bytes, width: item.width, height: item.height })
          : this.sendVoice(matchId, { bytes, seconds: item.seconds, mime: item.mime });
      }
    }
    throw new RangeError('no such failed message');
  }

  /** The encryption module, for sealing report evidence (ADR-0031). */
  get crypto(): ChatCrypto {
    return this.#crypto;
  }

  // ---- history ---------------------------------------------------------------------------------

  /** A chat's history, oldest first. */
  /** The member's hidden words (M5.6), kept in the encrypted vault on this device only. */
  async hiddenWords(): Promise<string[]> {
    return normalizeWords((await this.#vault.get<string[]>(HIDDEN_WORDS_KEY)) ?? []);
  }

  async setHiddenWords(words: readonly string[]): Promise<string[]> {
    const clean = normalizeWords(words);
    await this.#vault.put(HIDDEN_WORDS_KEY, clean);
    return clean;
  }

  async history(matchId: string): Promise<ChatItem[]> {
    const items: ChatItem[] = [];
    for (const key of await this.#vault.keys(`msg:${matchId}:`)) {
      const item = await this.#vault.get<ChatItem>(key);
      if (item) items.push(item);
    }
    return items;
  }
}
