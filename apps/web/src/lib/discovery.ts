/**
 * Discovery's small rules (TASKS M3.5), kept apart from the components so they can be tested.
 * Every swipe has a button alternative (CLAUDE.md accessibility); swipes are for touch only.
 */
export type Decision = 'like' | 'pass';

/** How far a card must travel, as a share of its width, before a swipe counts. */
export const SWIPE_SHARE = 0.35;
/** Below this many pixels a drag is a tap, whatever the card's width. */
export const SWIPE_MIN_PX = 80;

/** Right is like, left is pass; anything shorter than the threshold is no decision. */
export function swipeDecision(dx: number, cardWidth: number): Decision | null {
  const needed = Math.max(SWIPE_MIN_PX, cardWidth * SWIPE_SHARE);
  if (dx >= needed) return 'like';
  if (dx <= -needed) return 'pass';
  return null;
}

/** Arrow keys, approved as shortcuts: right likes, left passes. Nothing else. */
export function keyDecision(key: string): Decision | null {
  if (key === 'ArrowRight') return 'like';
  if (key === 'ArrowLeft') return 'pass';
  return null;
}

/** "3 Dec 2026", in South African English, without a padded day. */
export function shortDate(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-ZA', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Johannesburg',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${String(Number(get('day')))} ${get('month')} ${get('year')}`;
}

/** When the queue is this short, the next page is fetched, so the member never waits. */
export const REFILL_AT = 3;
