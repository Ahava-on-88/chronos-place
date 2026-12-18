import { describe, expect, it } from 'vitest';
import { ChatEngine } from '../src/lib/chat/engine';
import { hides, MAX_HIDDEN_WORDS, normalizeWords, parseWords } from '../src/lib/chat/filters';
import { MemoryStore } from '../src/lib/chat/store';
import { ChatVault } from '../src/lib/chat/vault';
import { fakeChatCrypto } from './support/fake-chat-crypto';
import { FakeRelay } from './support/fake-relay';

describe('member message filters (M5.6)', () => {
  it('reads what the member typed as a clean list', () => {
    expect(parseWords(' Status ,status\n\n Hook up ,')).toEqual(['status', 'hook up']);
    expect(normalizeWords(Array.from({ length: 80 }, (_, i) => `w${String(i)}`))).toHaveLength(
      MAX_HIDDEN_WORDS,
    );
  });

  it('hides whole words and phrases in any case, and nothing else', () => {
    const words = ['status', 'hook up'];
    expect(hides('What is your STATUS?', words)).toBe(true);
    expect(hides('Want to hook up later', words)).toBe(true);
    expect(hides('My statuses changed', words)).toBe(false);
    expect(hides('How was work?', words)).toBe(false);
    expect(hides('anything', [])).toBe(false);
  });

  it('treats the words as text, not patterns', () => {
    expect(hides('a+b', ['a+b'])).toBe(true);
    expect(hides('aab', ['a+b'])).toBe(false);
  });

  it('keeps the list encrypted on this device only', async () => {
    const relay = new FakeRelay();
    const store = new MemoryStore();
    const engine = new ChatEngine({
      api: relay.as('thandi'),
      crypto: fakeChatCrypto,
      vault: new ChatVault(store),
      now: relay.now,
    });
    expect(await engine.hiddenWords()).toEqual([]);
    expect(await engine.setHiddenWords(['SYNTH-WORD-marker', ' '])).toEqual(['synth-word-marker']);
    expect(await engine.hiddenWords()).toEqual(['synth-word-marker']);
    expect(JSON.stringify([...store.raw().values()])).not.toContain('synth-word-marker');
    expect(relay.seen).toEqual([]);
  });
});
