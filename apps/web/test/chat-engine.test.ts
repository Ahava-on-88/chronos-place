import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../src/lib/chat/engine';
import { ChatEngine, ONE_TIME_KEYS_TARGET } from '../src/lib/chat/engine';
import { ChatUnavailable } from '../src/lib/chat/api';
import { decodePayload, encodePayload } from '../src/lib/chat/message';
import { MemoryStore } from '../src/lib/chat/store';
import { ChatVault } from '../src/lib/chat/vault';
import { fakeChatCrypto } from './support/fake-chat-crypto';
import { FakeRelay } from './support/fake-relay';

const MATCH = 'aaaaaaaa-0000-4000-8000-000000000001';
const THANDI = 'thandi';
const KAGISO = 'kagiso';

function device(relay: FakeRelay, accountId: string, store = new MemoryStore()) {
  const vault = new ChatVault(store);
  const changes: string[][] = [];
  const engine = new ChatEngine({
    api: relay.as(accountId),
    crypto: fakeChatCrypto,
    vault,
    now: relay.now,
    onChange: (ids) => changes.push([...ids]),
  });
  return { engine, store, vault, changes };
}

function setup() {
  const relay = new FakeRelay();
  relay.match(MATCH, THANDI, KAGISO);
  return { relay, thandi: device(relay, THANDI), kagiso: device(relay, KAGISO) };
}

const texts = (items: ChatItem[]) =>
  items.map((i) =>
    i.kind === 'message'
      ? `${i.from}:${i.body}`
      : i.kind === 'card'
        ? `${i.from}:card-${i.shared ? 'shared' : 'stopped'}`
        : i.kind,
  );

describe('ChatEngine', () => {
  it('publishes a signed device once, with one-time keys', async () => {
    const { relay, thandi } = setup();
    const first = await thandi.engine.ready();
    expect(await thandi.engine.ready()).toBe(first);
    const published = relay.devices.get(THANDI);
    expect(published?.oneTimeKeys).toHaveLength(ONE_TIME_KEYS_TARGET);
    for (const key of [published?.fallback, ...(published?.oneTimeKeys ?? [])])
      expect(key?.signature.length).toBeGreaterThan(40);
  });

  it('carries a conversation both ways and keeps the history on each device', async () => {
    const { thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.send(MATCH, 'Hi Kagiso');
    expect(await kagiso.engine.sync()).toEqual(new Set([MATCH]));
    await kagiso.engine.send(MATCH, 'Hi Thandi!');
    await thandi.engine.sync();
    await thandi.engine.send(MATCH, 'Coffee on Saturday?');
    await kagiso.engine.sync();

    expect(texts(await thandi.engine.history(MATCH))).toEqual([
      'me:Hi Kagiso',
      'them:Hi Thandi!',
      'me:Coffee on Saturday?',
    ]);
    expect(texts(await kagiso.engine.history(MATCH))).toEqual([
      'them:Hi Kagiso',
      'me:Hi Thandi!',
      'them:Coffee on Saturday?',
    ]);
    expect(thandi.changes.flat()).toContain(MATCH);
  });

  it('never gives the server or the device storage plaintext', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    const secret = 'SYNTH-HEALTH-plaintext-marker';
    await thandi.engine.send(MATCH, `I live with ${secret}`);
    await kagiso.engine.sync();
    const everything = JSON.stringify([...relay.seen, ...relay.envelopes.map((e) => e.ciphertext)]);
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain(Buffer.from(secret).toString('base64').slice(0, 20));
    for (const store of [thandi.store, kagiso.store])
      for (const [key, value] of store.raw()) {
        expect(key).not.toContain(secret);
        const bytes = (value as { data?: ArrayBuffer }).data;
        if (bytes) expect(Buffer.from(bytes).toString('latin1')).not.toContain(secret);
      }
  });

  it('refuses keys whose signatures do not check out, and sends nothing', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    relay.tamper = (bundle) => ({
      ...bundle,
      fallbackKey: { ...bundle.fallbackKey, publicKey: bundle.oneTimeKey?.publicKey ?? '' },
    });
    await expect(thandi.engine.send(MATCH, 'hello')).rejects.toBeInstanceOf(ChatUnavailable);
    expect(relay.envelopes).toHaveLength(0);
    expect(texts(await thandi.engine.history(MATCH))).toEqual(['me:hello']);
    expect((await thandi.engine.history(MATCH))[0]).toMatchObject({ status: 'failed' });
  });

  it('follows a match to a new browser, with a security notice on both sides', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.send(MATCH, 'before');
    await kagiso.engine.sync();

    // Kagiso signs in on another browser: new keys, the old device is replaced.
    const moved = device(relay, KAGISO);
    await moved.engine.ready();
    await thandi.engine.send(MATCH, 'after');
    await moved.engine.sync();

    expect(texts(await thandi.engine.history(MATCH))).toEqual([
      'me:before',
      'security-changed',
      'me:after',
    ]);
    expect(texts(await moved.engine.history(MATCH))).toEqual(['them:after']);
    // And Kagiso's reply reaches Thandi through the new session.
    await moved.engine.send(MATCH, 'new browser, same me');
    await thandi.engine.sync();
    expect(texts(await thandi.engine.history(MATCH)).at(-1)).toBe('them:new browser, same me');
  });

  it('notes a security change when a known match starts over from a new identity', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.send(MATCH, 'one');
    await kagiso.engine.sync();
    const thandiAgain = device(relay, THANDI);
    await thandiAgain.engine.send(MATCH, 'from my laptop');
    await kagiso.engine.sync();
    expect(texts(await kagiso.engine.history(MATCH))).toEqual([
      'them:one',
      'security-changed',
      'them:from my laptop',
    ]);
  });

  it('marks what it cannot open, acknowledges it, and carries on', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    relay.inject(KAGISO, {
      matchId: MATCH,
      senderDeviceId: 'x',
      kind: 'MESSAGE',
      ciphertext: btoa('garbage'),
      sentAt: '2026-12-01T11:00:00.000Z',
    });
    relay.inject(KAGISO, {
      matchId: MATCH,
      senderDeviceId: 'x',
      kind: 'PRE_KEY',
      ciphertext: btoa('{"nope":1}'),
      sentAt: '2026-12-01T11:00:01.000Z',
    });
    await thandi.engine.send(MATCH, 'still works');
    await kagiso.engine.sync();
    expect(texts(await kagiso.engine.history(MATCH))).toEqual([
      'unreadable',
      'unreadable',
      'them:still works',
    ]);
    expect(relay.envelopes).toHaveLength(0);
  });

  it('keeps a message once when it arrives twice', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.send(MATCH, 'once');
    const copy = relay.envelopes[0];
    await kagiso.engine.sync();
    if (copy) relay.inject(KAGISO, copy);
    await kagiso.engine.sync();
    expect(texts(await kagiso.engine.history(MATCH))).toEqual(['them:once']);
  });

  it('survives a restart: state is reopened from the encrypted store', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.send(MATCH, 'one');
    await kagiso.engine.sync();
    const reopened = device(relay, THANDI, thandi.store);
    await reopened.engine.send(MATCH, 'two');
    await kagiso.engine.sync();
    expect(texts(await kagiso.engine.history(MATCH))).toEqual(['them:one', 'them:two']);
    expect(texts(await reopened.engine.history(MATCH))).toEqual(['me:one', 'me:two']);
  });

  it('tops one-time keys back up when matches have used them', async () => {
    const relay = new FakeRelay();
    const kagiso = device(relay, KAGISO);
    await kagiso.engine.ready();
    for (let i = 0; i < 35; i += 1) {
      const id = `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, '0')}`;
      relay.match(id, `m${String(i)}`, KAGISO);
      await device(relay, `m${String(i)}`).engine.send(id, 'hello');
    }
    await kagiso.engine.sync();
    expect(relay.devices.get(KAGISO)?.oneTimeKeys.length).toBeGreaterThanOrEqual(
      ONE_TIME_KEYS_TARGET - 1,
    );
  });

  it('refuses empty and overlong messages before touching anything', async () => {
    const { relay, thandi } = setup();
    await expect(thandi.engine.send(MATCH, '   ')).rejects.toBeInstanceOf(RangeError);
    await expect(thandi.engine.send(MATCH, 'x'.repeat(4_001))).rejects.toBeInstanceOf(RangeError);
    expect(relay.seen).toEqual([]);
  });
});

describe('ChatVault', () => {
  it('seals every value and binds it to its key', async () => {
    const store = new MemoryStore();
    const vault = new ChatVault(store);
    await vault.put('a', { body: 'private' });
    expect(await vault.get('a')).toEqual({ body: 'private' });
    expect(JSON.stringify([...store.raw().values()])).not.toContain('private');
    // A sealed value copied under another key does not open.
    await store.put('b', await store.get('a'));
    await expect(vault.get('b')).rejects.toBeDefined();
  });

  it('keeps one pickle key per device and forgets everything on destroy', async () => {
    const store = new MemoryStore();
    const vault = new ChatVault(store);
    const key = await vault.pickleKey();
    expect(key).toHaveLength(32);
    expect(await new ChatVault(store).pickleKey()).toEqual(key);
    await vault.destroy();
    expect(store.raw().size).toBe(0);
    expect(await new ChatVault(store).pickleKey()).not.toEqual(key);
  });
});

describe('health card messages (M4.4)', () => {
  it('tells the match a card was shared and then stopped, as pointers only', async () => {
    const { relay, thandi, kagiso } = setup();
    await kagiso.engine.ready();
    await thandi.engine.sendCard(MATCH, true);
    await kagiso.engine.sync();
    await thandi.engine.sendCard(MATCH, false);
    await kagiso.engine.sync();
    expect(texts(await kagiso.engine.history(MATCH))).toEqual([
      'them:card-shared',
      'them:card-stopped',
    ]);
    expect(texts(await thandi.engine.history(MATCH))).toEqual([
      'me:card-shared',
      'me:card-stopped',
    ]);
    expect(relay.envelopes).toHaveLength(0);
  });

  it('can never carry health information: anything beyond the pointer is refused', () => {
    const base = {
      v: 1,
      type: 'card-shared',
      id: crypto.randomUUID(),
      sentAt: new Date().toISOString(),
    } as const;
    expect(decodePayload(encodePayload(base))).toEqual(base);
    for (const extra of [{ conditions: ['x'] }, { note: 'x' }, { scope: 'FULL' }, { body: 'x' }])
      expect(
        decodePayload(new TextEncoder().encode(JSON.stringify({ ...base, ...extra }))),
      ).toBeUndefined();
    expect(() => encodePayload({ ...base, ...{ note: 'x' } } as never)).toThrow();
  });
});
