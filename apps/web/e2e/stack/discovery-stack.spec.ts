/**
 * Like → match end to end against the real services (TASKS M3.5 AC): identity, profile, matching,
 * discovery and the gateway, with an accessibility check on each screen. Two synthetic members
 * sign up at a spot of their own, one likes the other, and the other likes back in the browser.
 *
 * Needs the local stack; see `pnpm test:e2e:stack`. Synthetic data only (CLAUDE.md rule 6).
 */
import { expect, test } from '@playwright/test';
import { expectAccessible } from '../support/axe';
import { call, signUp } from './members';

/** A place in the Karoo nobody else in these tests uses, different each run. */
function somewhereQuiet() {
  return {
    latitude: Math.round((-31 - Math.random() * 1.5) * 100) / 100,
    longitude: Math.round((21 + Math.random() * 2) * 100) / 100,
  };
}
const letters = () =>
  Array.from({ length: 5 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    '',
  );

test('a member likes someone who liked them, and it is a match', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const where = somewhereQuiet();
  const theirName = `Bongani ${letters()}`;

  // The other member signs up and likes first, in a browser context of their own.
  const them = await browser.newContext({
    baseURL: testInfo.project.use.baseURL ?? 'http://localhost:3000',
  });
  const theirPage = await them.newPage();
  const theirId = await signUp(theirPage, them.request, {
    // The same digit as this worker, one sign-up after the other: codes cannot cross.
    worker: testInfo.parallelIndex,
    lastDigit: 1,
    name: theirName,
    where,
  });

  const myId = await signUp(page, page.context().request, {
    worker: testInfo.parallelIndex,
    lastDigit: 2,
    name: `Ayanda ${letters()}`,
    where,
  });
  const liked = await call<{ like: { matched: boolean } }>(them.request, 'Like', {
    accountId: myId,
  });
  expect(liked.like.matched).toBe(false);

  // In the browser: their card, then a like back.
  await page.goto('/feed');
  const card = page.getByRole('article', { name: `${theirName}, 34` });
  // First visit in development mode compiles the page: allow for it.
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page, 'stack: feed');
  await card.getByRole('button', { name: `Like ${theirName}` }).click();

  const dialog = page.getByRole('dialog', { name: "It's a match!" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(`You and ${theirName} like each other.`)).toBeVisible();
  await expectAccessible(page, 'stack: the match moment');
  await dialog.getByRole('link', { name: 'See your matches' }).click();

  await expect(page.getByText(`${theirName}, 34`)).toBeVisible({ timeout: 30_000 });
  await expectAccessible(page, 'stack: matches');

  // The other member sees the match too.
  const theirs = await call<{ matches: { edges: { node: { profile: { id: string } } }[] } }>(
    them.request,
    'Matches',
    { first: 10 },
  );
  expect(theirs.matches.edges.map((e) => e.node.profile.id)).toContain(myId);
  expect(theirId).not.toBe(myId);
  await them.close();
});
