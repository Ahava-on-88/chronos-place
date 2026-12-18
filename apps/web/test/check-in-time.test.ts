import { describe, expect, it } from 'vitest';
import { formatDue, timeLeft } from '@/lib/check-in-time';

// Local times, so the test holds in any time zone the runner uses.
const NOW = new Date(2026, 11, 19, 19, 0);

describe('formatDue', () => {
  it('shows only the time when the check-in is today', () => {
    expect(formatDue(new Date(2026, 11, 19, 21, 30), NOW)).toBe('21:30');
  });

  it('adds the day when the check-in is tomorrow', () => {
    expect(formatDue(new Date(2026, 11, 20, 1, 5), NOW)).toBe('Sun 01:05');
  });
});

describe('timeLeft', () => {
  it('counts hours and minutes, rounding up to the next minute', () => {
    expect(timeLeft(new Date(NOW.getTime() + 65 * 60_000 - 10_000), NOW)).toBe(
      '1 hour 5 minutes left',
    );
  });

  it('uses singular and plural words', () => {
    expect(timeLeft(new Date(NOW.getTime() + 60_000), NOW)).toBe('1 minute left');
    expect(timeLeft(new Date(NOW.getTime() + 120 * 60_000), NOW)).toBe('2 hours left');
  });

  it("says time's up once the time has passed", () => {
    expect(timeLeft(NOW, NOW)).toBe("Time's up");
    expect(timeLeft(new Date(NOW.getTime() - 60_000), NOW)).toBe("Time's up");
  });
});
