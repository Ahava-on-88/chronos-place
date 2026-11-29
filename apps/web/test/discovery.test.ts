import { describe, expect, it } from 'vitest';
import {
  FEED_COPY,
  FILTER_NOTES,
  MATCHES_COPY,
} from '../src/components/discovery/discovery-copy';
import { keyDecision, shortDate, SWIPE_MIN_PX, swipeDecision } from '../src/lib/discovery';

describe('discovery rules (M3.5)', () => {
  it('counts a swipe only past the threshold, right to like and left to pass', () => {
    expect(swipeDecision(200, 400)).toBe('like');
    expect(swipeDecision(-200, 400)).toBe('pass');
    expect(swipeDecision(100, 400)).toBeNull();
    // On a narrow card the minimum still applies, so a tap never decides.
    expect(swipeDecision(SWIPE_MIN_PX - 1, 100)).toBeNull();
    expect(swipeDecision(SWIPE_MIN_PX, 100)).toBe('like');
  });

  it('takes only the two approved arrow keys', () => {
    expect(keyDecision('ArrowRight')).toBe('like');
    expect(keyDecision('ArrowLeft')).toBe('pass');
    for (const key of ['Enter', ' ', 'ArrowUp', 'l', 'p']) expect(keyDecision(key)).toBeNull();
  });

  it('writes dates the South African way, in Johannesburg time', () => {
    expect(shortDate('2026-12-03T08:00:00.000Z')).toBe('3 Dec 2026');
    // 23:30 UTC on the 2nd is already the 3rd in Johannesburg.
    expect(shortDate('2026-12-02T23:30:00.000Z')).toBe('3 Dec 2026');
  });
});

describe('approved wording (M3.5)', () => {
  it('is person-first and never stigmatising', () => {
    const all = JSON.stringify([FEED_COPY, FILTER_NOTES, MATCHES_COPY]);
    expect(all).not.toMatch(/infected|sufferer|suffering|victim|afflicted|diseased|clean\b/i);
  });

  it('shows no filter note when the filter is off', () => {
    expect(FILTER_NOTES.OFF).toBeNull();
    for (const state of ['ON', 'TOO_FEW_NEARBY', 'NEEDS_YOUR_SHARING', 'UNAVAILABLE'] as const) {
      expect(FILTER_NOTES[state]).toBeTruthy();
    }
  });

  it('names the person in every button and confirmation', () => {
    expect(FEED_COPY.likeName('Lerato')).toBe('Like Lerato');
    expect(FEED_COPY.passOn('Lerato')).toBe('Pass on Lerato');
    expect(MATCHES_COPY.blockConfirm('Lerato')).toContain("They won't be told.");
  });
});
