import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAFETY, safetyChecks } from '../src/lib/chat/safety-checks';

describe('in-chat safety checks (M5.4)', () => {
  it.each([
    ['Can you send me R500 for airtime?', 'money'],
    ['I need money for the hospital bill', 'money'],
    ['Please lend me 2000 rand until Friday', 'money'],
    ['What are your bank details?', 'money'],
    ['My parcel is stuck, I just need the customs fee', 'money'],
    ['Let us talk on WhatsApp instead', 'offPlatform'],
    ['Add me on Telegram', 'offPlatform'],
    ['Text me on 082 555 0100', 'offPlatform'],
    ['Look at this https://example.com/x', 'offPlatform'],
    ['I trade bitcoin, I can show you', 'crypto'],
    ['Guaranteed returns every week', 'crypto'],
    ['This trading platform will double your money', 'crypto'],
  ])('flags "%s" as %s', (text, kind) => {
    expect(SAFETY.incoming(text)).toContain(kind);
  });

  it.each([
    'Hi! How was your weekend?',
    'I loved the hiking photo, where was it?',
    'My clinic visit went well today',
    'Coffee on Saturday?',
  ])('leaves an ordinary message alone: "%s"', (text) => {
    expect(SAFETY.incoming(text)).toEqual([]);
    expect(SAFETY.outgoing(text)).toEqual({ unkind: false, distress: false });
  });

  it.each(["You're disgusting", 'nobody wants you', 'stay away, you are diseased'])(
    'asks the writer to pause before sending "%s"',
    (text) => {
      expect(SAFETY.outgoing(text).unkind).toBe(true);
    },
  );

  it.each([
    'I want to die',
    'Sometimes I think about ending it, I want to end my life',
    'I feel suicidal',
  ])('offers support lines for "%s"', (text) => {
    expect(SAFETY.outgoing(text).distress).toBe(true);
    expect(SAFETY.supportLines.length).toBeGreaterThan(0);
  });

  it('rejects malformed rules instead of running without them', () => {
    expect(() => safetyChecks({ version: 1 })).toThrow();
  });

  it('keeps everything on the device: no network, storage or logging in the checks', () => {
    const source = readFileSync(
      new URL('../src/lib/chat/safety-checks.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(
      /fetch\(|XMLHttpRequest|localStorage|indexedDB|console\.|logger|sendBeacon|import\(['"]@apollo/,
    );
  });
});
