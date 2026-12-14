import { ATTACHMENT_LIMITS } from '@chronos/contracts/chat';
import { describe, expect, it } from 'vitest';
import { ChatEngine, type FileChatItem } from '../src/lib/chat/engine';
import { clock, decryptFile, encryptFile } from '../src/lib/chat/media';
import { decodePayload } from '../src/lib/chat/message';
import { MemoryStore } from '../src/lib/chat/store';
import { ChatVault } from '../src/lib/chat/vault';
import { fakeChatCrypto } from './support/fake-chat-crypto';
import { FakeRelay } from './support/fake-relay';

/** Chat photos and voice notes (TASKS M4.3, ADR-0032). Synthetic bytes only. */
const MATCH = 'aaaaaaaa-0000-4000-8000-000000000001';

function device(relay: FakeRelay, accountId: string) {
  const store = new MemoryStore();
  const engine = new ChatEngine({
    api: relay.as(accountId),
    crypto: fakeChatCrypto,
    vault: new ChatVault(store),
    now: relay.now,
  });
  return { engine, store };
}

function setup() {
  const relay = new FakeRelay();
  relay.match(MATCH, 'thandi', 'kagiso');
  return { relay, thandi: device(relay, 'thandi'), kagiso: device(relay, 'kagiso') };
}

/** Recognisable bytes, so a test can look for them anywhere they shouldn't be. */
const marked = (n: number) => {
  const bytes = new Uint8Array(n);
  const mark = new TextEncoder().encode('SYNTHETIC-PHOTO-BYTES');
  for (let i = 0; i < n; i += 1) bytes[i] = mark[i % mark.length] ?? 0;
  return bytes;
};

const includes = (haystack: Uint8Array, needle: Uint8Array) => {
  outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};

const files = async (engine: ChatEngine) =>
  (await engine.history(MATCH)).filter(
    (i): i is FileChatItem => i.kind === 'photo' || i.kind === 'voice',
  );

describe('chat files', () => {
  it('encrypts a file with its own key and refuses one that was swapped', async () => {
    const one = await encryptFile(marked(64));
    const two = await encryptFile(marked(64));
    expect(one.fileKey.key).not.toBe(two.fileKey.key);
    expect(includes(one.ciphertext, marked(21))).toBe(false);
    expect(await decryptFile(one.ciphertext, one.fileKey)).toEqual(marked(64));
    await expect(decryptFile(two.ciphertext, one.fileKey)).rejects.toThrow();
    const flipped = one.ciphertext.slice();
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    await expect(decryptFile(flipped, { ...one.fileKey })).rejects.toThrow();
  });

  it('sends a photo: the server holds only ciphertext, and the key travels in the message', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    const photo = marked(5000);
    const sent = await thandi.engine.sendPhoto(MATCH, { bytes: photo, width: 640, height: 480 });
    expect(sent).toMatchObject({ kind: 'photo', from: 'me', status: 'sent', width: 640 });

    const [stored] = [...relay.files.values()];
    expect(stored?.bytes.byteLength).toBe(5000 + 16);
    expect(includes(stored?.bytes ?? new Uint8Array(), marked(21))).toBe(false);
    for (const seen of relay.seen) expect(seen).not.toContain('SYNTHETIC');

    await kagiso.engine.sync();
    const [received] = await files(kagiso.engine);
    expect(received).toMatchObject({ kind: 'photo', from: 'them', width: 640, height: 480 });
    if (!received) throw new Error('no photo');
    expect(await kagiso.engine.fileOf(MATCH, received)).toEqual({ bytes: photo });
    // Kept on the device, encrypted: no second download.
    relay.deleteFile(received.attachmentId ?? '');
    expect(await kagiso.engine.fileOf(MATCH, received)).toEqual({ bytes: photo });
    const [mine] = await files(thandi.engine);
    if (!mine) throw new Error('no photo');
    expect(await thandi.engine.fileOf(MATCH, mine)).toEqual({ bytes: photo });
  });

  it('sends a voice note with its length, capped at 2 minutes', async () => {
    const { thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.sendVoice(MATCH, {
      bytes: marked(800),
      seconds: 130,
      mime: 'audio/webm;codecs=opus',
    });
    await kagiso.engine.sync();
    const [voice] = await files(kagiso.engine);
    expect(voice).toMatchObject({ kind: 'voice', seconds: ATTACHMENT_LIMITS.maxVoiceSeconds });
  });

  it('says a file is no longer available once the server deleted it', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.sendPhoto(MATCH, { bytes: marked(100), width: 1, height: 1 });
    await kagiso.engine.sync();
    const [photo] = await files(kagiso.engine);
    if (!photo) throw new Error('no photo');
    relay.deleteFile(photo.attachmentId ?? '');
    expect(await kagiso.engine.fileOf(MATCH, photo)).toBe('gone');
  });

  it('refuses a file whose bytes were replaced on the server', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.sendPhoto(MATCH, { bytes: marked(100), width: 1, height: 1 });
    await kagiso.engine.sync();
    const [photo] = await files(kagiso.engine);
    const stored = relay.files.get(photo?.attachmentId ?? '');
    if (!photo || !stored) throw new Error('no photo');
    stored.bytes = (await encryptFile(marked(100))).ciphertext;
    expect(await kagiso.engine.fileOf(MATCH, photo)).toBe('failed');
  });

  it('refuses files over the limit before anything is stored or uploaded', async () => {
    const { relay, thandi } = setup();
    await expect(
      thandi.engine.sendPhoto(MATCH, {
        bytes: new Uint8Array(ATTACHMENT_LIMITS.maxPhotoBytes),
        width: 1,
        height: 1,
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      thandi.engine.sendVoice(MATCH, { bytes: new Uint8Array(), seconds: 1, mime: 'audio/webm' }),
    ).rejects.toThrow(RangeError);
    expect(await thandi.engine.history(MATCH)).toEqual([]);
    expect(relay.files.size).toBe(0);
  });

  it('keeps a failed photo to try again, and sends it again as a new upload', async () => {
    const { relay, kagiso } = setup();
    await kagiso.engine.ready();
    const api = relay.as('thandi');
    let failing = true;
    const engine = new ChatEngine({
      api: {
        ...api,
        upload: (url, bytes) =>
          failing ? Promise.reject(new Error('offline')) : api.upload(url, bytes),
      },
      crypto: fakeChatCrypto,
      vault: new ChatVault(new MemoryStore()),
      now: relay.now,
    });
    await expect(
      engine.sendPhoto(MATCH, { bytes: marked(50), width: 2, height: 2 }),
    ).rejects.toThrow('offline');
    const [failed] = await files(engine);
    expect(failed?.status).toBe('failed');
    failing = false;
    await engine.retry(MATCH, failed?.id ?? '');
    expect((await files(engine)).map((f) => f.status)).toEqual(['sent']);
    await kagiso.engine.sync();
    const [got] = await files(kagiso.engine);
    if (!got) throw new Error('no photo');
    expect(await kagiso.engine.fileOf(MATCH, got)).toEqual({ bytes: marked(50) });
  });

  it('only accepts well-formed file messages', () => {
    const photo = {
      v: 1,
      type: 'photo',
      id: crypto.randomUUID(),
      sentAt: new Date().toISOString(),
      attachmentId: crypto.randomUUID(),
      key: 'a'.repeat(43) + '=',
      iv: 'a'.repeat(16),
      sha256: 'a'.repeat(43) + '=',
      width: 10,
      height: 10,
    };
    const parse = (v: object) => decodePayload(new TextEncoder().encode(JSON.stringify(v)));
    expect(parse(photo)).toEqual(photo);
    for (const bad of [{ caption: 'x' }, { width: 0 }, { key: 'not base64!' }, { url: 'x' }])
      expect(parse({ ...photo, ...bad })).toBeUndefined();
  });

  it('formats voice note lengths', () => {
    expect([clock(0), clock(42), clock(61.4), clock(120)]).toEqual([
      '0:00',
      '0:42',
      '1:01',
      '2:00',
    ]);
  });
});
