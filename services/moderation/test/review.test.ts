import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkResolution,
  decodeCursor,
  dueAt,
  encodeCursor,
  RESPONSE_TARGET_MINUTES,
  type Resolution,
} from '../src/reports/review-store.js';

const base: Resolution = {
  reportId: randomUUID(),
  staffId: 'mod-1',
  action: 'warn',
  reason: 'harassment',
  suspendDays: undefined,
  photoId: undefined,
};

describe('response targets (TASKS M5.1)', () => {
  it('gives threats to out someone and possible minors 15 minutes', () => {
    expect(RESPONSE_TARGET_MINUTES.critical).toBe(15);
    const created = new Date('2026-12-17T10:00:00Z');
    expect(dueAt(created, 'critical').toISOString()).toBe('2026-12-17T10:15:00.000Z');
  });

  it('gets later as severity falls', () => {
    const { critical, high, medium, low } = RESPONSE_TARGET_MINUTES;
    expect(critical).toBeLessThan(high);
    expect(high).toBeLessThan(medium);
    expect(medium).toBeLessThan(low);
  });
});

describe('decisions', () => {
  it('accepts an action with a fitting reason', () => {
    expect(checkResolution(base)).toBe(true);
    expect(checkResolution({ ...base, action: 'suspend', suspendDays: 7 })).toBe(true);
    expect(checkResolution({ ...base, action: 'remove_photo', photoId: randomUUID() })).toBe(true);
    expect(checkResolution({ ...base, action: 'no_action', reason: 'not_a_violation' })).toBe(true);
  });

  it('pairs "no action" with "not a violation" and nothing else', () => {
    expect(checkResolution({ ...base, action: 'no_action' })).toBe(false);
    expect(checkResolution({ ...base, action: 'ban', reason: 'not_a_violation' })).toBe(false);
  });

  it('needs a length for a suspension, and a photo for a removal, and neither otherwise', () => {
    expect(checkResolution({ ...base, action: 'suspend' })).toBe(false);
    expect(checkResolution({ ...base, action: 'suspend', suspendDays: 0 })).toBe(false);
    expect(checkResolution({ ...base, action: 'suspend', suspendDays: 366 })).toBe(false);
    expect(checkResolution({ ...base, suspendDays: 7 })).toBe(false);
    expect(checkResolution({ ...base, action: 'remove_photo' })).toBe(false);
    expect(checkResolution({ ...base, action: 'ban', photoId: randomUUID() })).toBe(false);
  });
});

describe('page tokens', () => {
  it('round-trip, and anything else is refused', () => {
    const c = { r: 3, t: '2026-12-17T10:00:00.000Z', i: randomUUID() };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    for (const bad of ['', 'x', Buffer.from('{"r":9}').toString('base64url')])
      expect(decodeCursor(bad)).toBeUndefined();
  });
});
