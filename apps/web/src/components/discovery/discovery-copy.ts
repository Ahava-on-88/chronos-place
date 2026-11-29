/**
 * Member-facing wording for discovery, matches and the blocked list (TASKS M3.5), approved
 * 2026-11-29. Person-first, stigma-free language (CLAUDE.md). Change only with the product
 * owner's approval.
 */
import type { ConditionFilterState } from '@chronos/contracts/graphql/types';

export const FEED_COPY = {
  empty:
    "You've seen everyone nearby for now. Check back soon, or widen your distance in your preferences.",
  noArea: 'Share your area to see people near you.',
  setArea: 'Set your area',
  noProfile: 'Finish your profile to start meeting people.',
  finishProfile: 'Finish your profile',
  pass: 'Pass',
  like: 'Like',
  passOn: (name: string) => `Pass on ${name}`,
  likeName: (name: string) => `Like ${name}`,
} as const;

/** Notes about the member's own condition filter. None when it is off. */
export const FILTER_NOTES: Record<ConditionFilterState, string | null> = {
  OFF: null,
  ON: 'Showing people who match your condition filters.',
  TOO_FEW_NEARBY:
    "Not enough people near you match your condition filters yet, so you're seeing everyone who fits your preferences.",
  NEEDS_YOUR_SHARING:
    "Condition filters work once your own health profile is shared with members and filters are on. For now you're seeing everyone who fits your preferences.",
  UNAVAILABLE:
    "We couldn't apply your condition filters just now, so you're seeing everyone who fits your preferences.",
};

export const MATCH_COPY = {
  heading: "It's a match!",
  body: (name: string) => `You and ${name} like each other.`,
  messagesSoon: 'Messages are coming soon.',
  seeMatches: 'See your matches',
  keepBrowsing: 'Keep browsing',
} as const;

export const MATCHES_COPY = {
  empty: "No matches yet. When someone you like likes you back, they'll appear here.",
  unmatch: 'Unmatch',
  block: 'Block',
  unmatchConfirm: (name: string) =>
    `Unmatch ${name}? You won't be matched again, and any health details you shared stop being visible to them.`,
  blockConfirm: (name: string) =>
    `Block ${name}? You'll both disappear from each other everywhere on Chronos Place. They won't be told.`,
} as const;

export const BLOCKED_COPY = {
  heading: 'Blocked members',
  empty: "You haven't blocked anyone.",
  unblock: 'Unblock',
  unblockConfirm: (name: string) => `Unblock ${name}? This doesn't bring back your match or likes.`,
} as const;
