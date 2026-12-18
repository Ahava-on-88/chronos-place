/**
 * Date safety page and the safety contact's confirm page (TASKS M5.7, ADR-0034). The gateway is
 * mocked; names and addresses are synthetic (CLAUDE.md rule 6).
 */
import { expect, test } from '@playwright/test';
import { expectAccessible } from './support/axe';
import { gqlError, mockGraphQL, signedIn } from './support/graphql';

const LINK_CODE = 'A'.repeat(43);
const CONTACT = { name: 'Sam', emailHint: 's***@example.test', confirmedAt: null };

test.describe('date safety page', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  test('adds a safety contact and waits for them to agree', async ({ page }) => {
    let contact: (typeof CONTACT & { confirmed: boolean }) | null = null;
    const calls = await mockGraphQL(page, {
      DateSafety: () => ({ dateSafety: { trustedContact: contact, checkIn: null } }),
      SetTrustedContact: () => {
        contact = { ...CONTACT, confirmed: false };
        return { setTrustedContact: contact };
      },
    });
    await page.goto('/safety');
    await expect(page).toHaveTitle(/Date safety/);
    await expect(page.getByText('Add a safety contact above to start a check-in.')).toBeVisible();
    await expectAccessible(page, 'date safety, no contact');

    await page.getByLabel('Their name').fill('Sam');
    await page.getByLabel('Their email address').fill('sam@example.test');
    await page.getByLabel('Your name, as they know you').fill('Lee');
    await page.getByRole('button', { name: 'Ask them' }).click();

    await expect(page.getByText(/We've asked Sam/)).toBeVisible();
    await expect(page.getByText('You can start a check-in once Sam agrees.')).toBeVisible();
    const set = calls.find((c) => c.operationName === 'SetTrustedContact');
    expect(set?.variables).toEqual({
      input: { name: 'Sam', email: 'sam@example.test', yourName: 'Lee' },
    });
  });

  test('starts a check-in and marks it safe', async ({ page }) => {
    let checkIn: Record<string, unknown> | null = null;
    const calls = await mockGraphQL(page, {
      DateSafety: () => ({
        dateSafety: {
          trustedContact: { ...CONTACT, confirmed: true, confirmedAt: '2026-12-18T10:00:00Z' },
          checkIn,
        },
      }),
      StartCheckIn: (variables) => {
        const input = (variables as { input: { dueAt: string; plans: string | null } }).input;
        checkIn = { id: 'c1', dueAt: input.dueAt, plans: input.plans, alertedAt: null };
        return { startCheckIn: checkIn };
      },
      CheckInSafe: () => {
        checkIn = null;
        return { checkInSafe: true };
      },
    });
    await page.goto('/safety');
    await expect(page.getByText(/Sam .* has agreed/)).toBeVisible();

    await page.getByLabel('When should we expect you to check in?').selectOption({ index: 1 });
    await page.getByLabel('Your plans (optional)').fill('Coffee at the market, then home.');
    await page.getByRole('button', { name: 'Start check-in' }).click();

    await expect(page.getByText(/^Check in by/)).toBeVisible();
    await expect(page.getByText('1 hour left')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel check-in' })).toBeVisible();
    await expectAccessible(page, 'date safety, check-in open');
    const start = calls.find((c) => c.operationName === 'StartCheckIn');
    expect(start?.variables).toMatchObject({
      input: { plans: 'Coffee at the market, then home.', sharePlansNow: false },
    });

    await page.getByRole('button', { name: "I'm safe" }).click();
    await expect(page.getByText('Thanks for checking in.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start check-in' })).toBeVisible();
  });

  test('the top bar links to the page', async ({ page }) => {
    await mockGraphQL(page, {
      DateSafety: () => ({ dateSafety: { trustedContact: null, checkIn: null } }),
    });
    await page.goto('/safety');
    await page.getByRole('link', { name: 'Date safety' }).click();
    await expect(page).toHaveURL(/\/safety$/);
  });
});

test.describe('safety contact confirm page', () => {
  test('agrees from the link, drops the code from the address, and stays neutral', async ({
    page,
  }) => {
    const calls = await mockGraphQL(page, {
      ConfirmTrustedContact: () => ({ confirmTrustedContact: { memberName: 'Lee' } }),
    });
    await page.goto(`/safety/confirm#${LINK_CODE}`);
    await expect(page.getByText("Thank you. You're now Lee's safety contact.")).toBeVisible();
    await expect(page).toHaveTitle('Safety check-in');
    expect(new URL(page.url()).hash).toBe('');
    expect(calls.find((c) => c.operationName === 'ConfirmTrustedContact')?.variables).toEqual({
      linkCode: LINK_CODE,
    });
    await expectAccessible(page, 'confirm page, agreed');
  });

  test('says when the link has expired', async ({ page }) => {
    await mockGraphQL(page, {
      ConfirmTrustedContact: () => gqlError('NOT_FOUND', 'Expired.'),
    });
    await page.goto(`/safety/confirm#${LINK_CODE}`);
    await expect(page.getByText(/This link has expired or was already used/)).toBeVisible();
  });

  test('says when the link is incomplete, without calling the server', async ({ page }) => {
    const calls = await mockGraphQL(page, {});
    await page.goto('/safety/confirm#short');
    await expect(page.getByText(/This link isn't complete/)).toBeVisible();
    expect(calls).toEqual([]);
  });
});
