import { describe, expect, it } from 'vitest';
import {
  CHAT_LIMITS,
  CHAT_NUDGE_CHANNEL,
  chatNudgeSchema,
  signedKeyMessage,
} from '../src/chat/index.js';

const ACCOUNT = '00000000-0000-4000-8000-000000000001';

describe('chat limits and nudge (ADR-0029)', () => {
  it('holds the approved limits', () => {
    expect(CHAT_LIMITS.sendsPerMinute).toBe(30);
    expect(CHAT_LIMITS.envelopeTtlDays).toBe(30);
    expect(CHAT_LIMITS.maxCiphertextBytes).toBe(65_536);
    expect(CHAT_LIMITS.maxOneTimeKeys).toBe(100);
  });

  it('versions the nudge channel', () => {
    expect(CHAT_NUDGE_CHANNEL).toMatch(/:v1$/);
  });

  it('accepts a nudge naming the recipient only', () => {
    expect(chatNudgeSchema.parse({ accountId: ACCOUNT })).toEqual({ accountId: ACCOUNT });
  });

  it('rejects a nudge that carries anything more (no sender, match, count or content)', () => {
    for (const extra of [{ senderId: ACCOUNT }, { matchId: ACCOUNT }, { count: 1 }, { text: 'hi' }])
      expect(chatNudgeSchema.safeParse({ accountId: ACCOUNT, ...extra }).success).toBe(false);
  });

  it('builds versioned signing messages that differ by key kind', () => {
    expect(signedKeyMessage('fallback', 'AAAAAQ', 'pk')).toBe('chronos-fallback-key/1|AAAAAQ|pk');
    expect(signedKeyMessage('one-time', 'AAAAAQ', 'pk')).toBe('chronos-one-time-key/1|AAAAAQ|pk');
  });
});

describe('chat attachments (ADR-0032)', () => {
  it('holds the approved limits', async () => {
    const { ATTACHMENT_LIMITS } = await import('../src/chat/index.js');
    expect(ATTACHMENT_LIMITS.maxPhotoBytes).toBeGreaterThan(10 * 1024 * 1024);
    expect(ATTACHMENT_LIMITS.maxPhotoBytes).toBeLessThan(10 * 1024 * 1024 + 4096);
    expect(ATTACHMENT_LIMITS.maxVoiceSeconds).toBe(120);
    expect(ATTACHMENT_LIMITS.ttlDays).toBe(30);
  });
});
