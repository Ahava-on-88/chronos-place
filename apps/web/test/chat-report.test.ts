import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../src/lib/chat/engine';
import { buildEvidence, evidenceSchema, sealEvidence } from '../src/lib/chat/report';
import { fakeChatCrypto } from './support/fake-chat-crypto';

const msg = (n: number, from: 'me' | 'them' = 'them'): ChatItem => ({
  kind: 'message',
  id: `m${String(n)}`,
  from,
  body: `message ${String(n)}`,
  sentAt: new Date(Date.UTC(2026, 11, 1, 12, 0, n)).toISOString(),
  status: from === 'me' ? 'sent' : 'received',
});

describe('report evidence (ADR-0031)', () => {
  it('keeps only messages, at most 20, with the note', () => {
    const items = [
      ...Array.from({ length: 25 }, (_, i) => msg(i)),
      { kind: 'unreadable', id: 'u', sentAt: '2026-12-01T00:00:00.000Z' } as ChatItem,
    ];
    const evidence = buildEvidence(items, '  It started last week.  ');
    expect(evidence?.messages).toHaveLength(20);
    expect(evidence?.note).toBe('It started last week.');
    expect(evidence?.messages[0]).toEqual({
      from: 'them',
      body: 'message 0',
      sentAt: msg(0).sentAt,
    });
  });

  it('sends nothing when nothing was chosen or written', () => {
    expect(buildEvidence([], '   ')).toBeUndefined();
  });

  it('never carries ids, statuses or anything beyond the schema', () => {
    expect(() => evidenceSchema.parse({ v: 1, messages: [{ ...msg(1), id: 'x' }] })).toThrow();
  });

  it('seals to the key, bound to the report id, as base64', () => {
    const evidence = buildEvidence([msg(1)], 'SYNTH-HEALTH-marker');
    if (!evidence) throw new Error('no evidence');
    const key = { keyId: 'mod-1', publicKey: 'A'.repeat(43) };
    const sealed = sealEvidence(fakeChatCrypto, key, evidence, 'report-1');
    expect(sealed.keyId).toBe('mod-1');
    expect(Buffer.from(sealed.ciphertext, 'base64').toString('latin1')).not.toContain(
      'SYNTH-HEALTH',
    );
    expect(sealEvidence(fakeChatCrypto, key, evidence, 'report-2').ciphertext).not.toBe(
      sealed.ciphertext,
    );
  });
});
