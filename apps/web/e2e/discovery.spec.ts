/**
 * Discovery, the match moment, matches and blocked members (TASKS M3.5), with the gateway mocked.
 * Synthetic people only (CLAUDE.md rule 6). The full like → match run through the real services is
 * e2e/stack/discovery-stack.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible } from './support/axe';
import { mockGraphQL, signedIn } from './support/graphql';

const person = (id: string, displayName: string, age = 31) => ({
  id,
  displayName,
  age,
  bio: `Synthetic bio for ${displayName}.`,
  areaLabel: 'Soweto',
  distanceKm: 4,
  verified: true,
  photos: [],
  prompts: [{ id: 'laugh', question: 'What makes me laugh', answer: 'Synthetic answer' }],
});
const LERATO = person('11111111-1111-4111-8111-000000000001', 'Lerato');
const THABO = person('11111111-1111-4111-8111-000000000002', 'Thabo', 34);
const ZANELE = person('11111111-1111-4111-8111-000000000003', 'Zanele', 29);

function feed(nodes: object[], over: Record<string, unknown> = {}) {
  return {
    feed: {
      status: 'OK',
      conditionFilter: 'OFF',
      edges: nodes.map((node) => ({ node })),
      pageInfo: { endCursor: null, hasNextPage: false },
      ...over,
    },
  };
}

/** A gateway where Thabo has already liked the member back. */
async function discoveryGateway(page: Page, over: Record<string, unknown> = {}) {
  return mockGraphQL(page, {
    Feed: () => feed([LERATO, THABO, ZANELE], over),
    Like: (v) =>
      v['accountId'] === THABO.id
        ? {
            like: {
              matched: true,
              match: { id: 'm1', profile: { id: THABO.id, displayName: 'Thabo' } },
            },
          }
        : { like: { matched: false, match: null } },
    Pass: () => ({ pass: true }),
    Block: () => ({ block: true }),
  });
}

test.beforeEach(async ({ page }) => {
  await signedIn(page);
});

test('likes and passes with the buttons and the arrow keys, then matches', async ({ page }) => {
  const calls = await discoveryGateway(page);
  await page.goto('/feed');
  await expect(page.getByRole('article', { name: 'Lerato, 31' })).toBeVisible();
  await expect(page.getByText('4 km away')).toBeVisible();
  await expectAccessible(page, 'feed: a card');

  // Buttons name the person, for screen readers.
  await page.getByRole('button', { name: 'Pass on Lerato' }).click();
  await expect(page.getByRole('article', { name: 'Thabo, 34' })).toBeVisible();

  // The approved shortcut: right arrow likes. Thabo liked back, so it's a match.
  await page.keyboard.press('ArrowRight');
  const dialog = page.getByRole('dialog', { name: "It's a match!" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('You and Thabo like each other.')).toBeVisible();
  await expect(dialog.getByText('Messages are coming soon.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Keep browsing' })).toBeFocused();
  await expectAccessible(page, 'feed: the match moment');
  // Arrow keys do nothing while the dialog is open.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('article', { name: 'Zanele, 29' })).toBeVisible();

  expect(calls.filter((c) => ['Like', 'Pass'].includes(c.operationName))).toEqual([
    { operationName: 'Pass', variables: { accountId: LERATO.id } },
    { operationName: 'Like', variables: { accountId: THABO.id } },
  ]);

  await page.getByRole('button', { name: 'Like Zanele' }).click();
  await expect(
    page.getByText("You've seen everyone nearby for now.", { exact: false }),
  ).toBeVisible();
});

test('a touch swipe right likes, and a short drag does nothing', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Swipes are for touch screens; buttons and keys cover the rest.');
  const calls = await discoveryGateway(page);
  await page.goto('/feed');
  const card = page.getByRole('article', { name: 'Lerato, 31' });
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  if (!box) throw new Error('no card');
  const swipe = async (dx: number) => {
    const y = box.y + box.height / 2;
    const x = box.x + box.width / 2;
    const base = { pointerType: 'touch', pointerId: 7, isPrimary: true, clientY: y };
    await card.dispatchEvent('pointerdown', { ...base, clientX: x });
    await card.dispatchEvent('pointermove', { ...base, clientX: x + dx / 2 });
    await card.dispatchEvent('pointerup', { ...base, clientX: x + dx });
  };
  await swipe(30);
  await expect(card).toBeVisible();
  await swipe(box.width * 0.6);
  await expect(page.getByRole('article', { name: 'Thabo, 34' })).toBeVisible();
  expect(calls.filter((c) => c.operationName === 'Like')).toEqual([
    { operationName: 'Like', variables: { accountId: LERATO.id } },
  ]);
});

test('blocks from the card, after confirming', async ({ page }) => {
  const calls = await discoveryGateway(page);
  await page.goto('/feed');
  await page.getByRole('button', { name: 'More options for Lerato' }).click();
  await page.getByRole('button', { name: 'Block' }).click();
  const confirm = page.getByRole('dialog', { name: 'Block' });
  await expect(
    confirm.getByText(
      "Block Lerato? You'll both disappear from each other everywhere on Chronos Place. They won't be told.",
    ),
  ).toBeVisible();
  // Cancel, the safe choice, has focus.
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectAccessible(page, 'feed: block confirmation');
  await confirm.getByRole('button', { name: 'Block' }).click();
  await expect(page.getByRole('article', { name: 'Thabo, 34' })).toBeVisible();
  expect(calls.filter((c) => c.operationName === 'Block')).toEqual([
    { operationName: 'Block', variables: { accountId: LERATO.id } },
  ]);
});

test('explains an empty feed, a missing area and each condition filter note', async ({ page }) => {
  let answer = feed([], { status: 'LOCATION_REQUIRED' });
  await mockGraphQL(page, { Feed: () => answer });
  await page.goto('/feed');
  await expect(page.getByText('Share your area to see people near you.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set your area' })).toBeVisible();
  await expectAccessible(page, 'feed: no area');

  const notes = {
    ON: 'Showing people who match your condition filters.',
    TOO_FEW_NEARBY:
      "Not enough people near you match your condition filters yet, so you're seeing everyone who fits your preferences.",
    NEEDS_YOUR_SHARING:
      "Condition filters work once your own health profile is shared with members and filters are on. For now you're seeing everyone who fits your preferences.",
    UNAVAILABLE:
      "We couldn't apply your condition filters just now, so you're seeing everyone who fits your preferences.",
  };
  for (const [state, note] of Object.entries(notes)) {
    answer = feed([LERATO], { conditionFilter: state });
    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: note })).toBeVisible();
  }
  answer = feed([LERATO], { conditionFilter: 'OFF' });
  await page.reload();
  await expect(page.getByRole('article', { name: 'Lerato, 31' })).toBeVisible();
  await expect(page.getByText('condition filters', { exact: false })).toHaveCount(0);

  answer = feed([], { status: 'PROFILE_REQUIRED' });
  await page.reload();
  await expect(page.getByText('Finish your profile to start meeting people.')).toBeVisible();
});

test('lists matches, and unmatches after confirming', async ({ page }) => {
  let matches = [
    { id: 'm1', matchedAt: '2026-12-03T08:00:00.000Z', profile: { ...THABO, photos: [] } },
  ];
  const calls = await mockGraphQL(page, {
    Matches: () => ({
      matches: {
        edges: matches.map((node) => ({ node })),
        pageInfo: { endCursor: null, hasNextPage: false },
      },
    }),
    Unmatch: () => {
      matches = [];
      return { unmatch: true };
    },
  });
  await page.goto('/matches');
  await expect(page.getByText('Thabo, 34')).toBeVisible();
  await expect(page.getByText('Matched 3 Dec 2026')).toBeVisible();
  await expectAccessible(page, 'matches');
  await page.getByRole('button', { name: 'Unmatch Thabo' }).click();
  const confirm = page.getByRole('dialog', { name: 'Unmatch' });
  await expect(
    confirm.getByText(
      "Unmatch Thabo? You won't be matched again, and any health details you shared stop being visible to them.",
    ),
  ).toBeVisible();
  await confirm.getByRole('button', { name: 'Unmatch' }).click();
  await expect(
    page.getByText("No matches yet. When someone you like likes you back, they'll appear here."),
  ).toBeVisible();
  expect(calls.filter((c) => c.operationName === 'Unmatch')).toEqual([
    { operationName: 'Unmatch', variables: { matchId: 'm1' } },
  ]);
});

test('shows blocked members by first name, and unblocks after confirming', async ({ page }) => {
  let blocked: object[] = [
    { accountId: LERATO.id, displayName: 'Lerato', blockedAt: '2026-12-01T10:00:00.000Z' },
    // No profile any more: left out, never shown blank.
    { accountId: ZANELE.id, displayName: null, blockedAt: '2026-11-30T10:00:00.000Z' },
  ];
  await mockGraphQL(page, {
    BlockedMembers: () => ({ blockedMembers: blocked }),
    Unblock: () => {
      blocked = [];
      return { unblock: true };
    },
  });
  await page.goto('/profile');
  const section = page.getByRole('region', { name: 'Blocked members' });
  await expect(section.getByText('Lerato')).toBeVisible();
  await expect(section.getByRole('listitem')).toHaveCount(1);
  await expectAccessible(page, 'profile: blocked members');
  await section.getByRole('button', { name: 'Unblock Lerato' }).click();
  const confirm = page.getByRole('dialog', { name: 'Unblock' });
  await expect(
    confirm.getByText("Unblock Lerato? This doesn't bring back your match or likes."),
  ).toBeVisible();
  await confirm.getByRole('button', { name: 'Unblock' }).click();
  await expect(section.getByText("You haven't blocked anyone.")).toBeVisible();
});
