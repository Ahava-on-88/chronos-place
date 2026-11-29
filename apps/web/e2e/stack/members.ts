/**
 * Helpers for the stack tests (TASKS M1.7, M3.5): synthetic numbers, one-time codes from Mailpit,
 * and members signed up through the app's own GraphQL endpoint with the approved operations.
 * Synthetic data only (CLAUDE.md rule 6).
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { OPERATIONS } from '../../src/graphql/operations.generated';

/** Local Mailpit, where identity delivers codes in development (ADR-0006). */
const MAILPIT = 'http://127.0.0.1:8025';

/**
 * A synthetic South African mobile number. The local "SMS" only shows the last two digits, so
 * the first of them is the worker's index: runs in parallel never read each other's codes.
 */
export function syntheticNumber(worker: number, lastDigit?: number) {
  const middle = String(Math.floor(Math.random() * 1e5)).padStart(5, '0');
  const last = lastDigit ?? Math.floor(Math.random() * 10);
  return `082${middle}${String(worker % 10)}${String(last % 10)}`;
}

/** The code from the newest local "SMS" to this number (Mailpit stands in for the provider). */
export async function codeFor(page: Page, number: string, after: number): Promise<string> {
  const subject = `SMS to ••${number.slice(-2)}`;
  let code: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`${MAILPIT}/api/v1/messages?limit=50`);
        const { messages } = (await res.json()) as {
          messages: { Created: string; Subject: string; Snippet: string }[];
        };
        // Newest first; the exact subject, sent after this sign-in started.
        const fresh = messages.find(
          (m) => m.Subject === subject && Date.parse(m.Created) >= after - 1000,
        );
        code = /\b(\d{6})\b/.exec(fresh?.Snippet ?? '')?.[1];
        return code;
      },
      { message: 'the one-time code reaches Mailpit', timeout: 15_000 },
    )
    .toBeTruthy();
  return code ?? '';
}

type Operation = keyof typeof OPERATIONS;

/** One approved operation, by hash, through the web app's /api/graphql (as the browser sends it). */
export async function call<T>(
  request: APIRequestContext,
  operationName: Operation,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const { hash, text } = OPERATIONS[operationName];
  const res = await request.post('/api/graphql', {
    data: {
      operationName,
      query: text,
      variables,
      extensions: { persistedQuery: { version: 1, sha256Hash: hash } },
    },
  });
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length) throw new Error(`${operationName}: ${body.errors[0]?.message ?? ''}`);
  return body.data as T;
}

/**
 * Signs a synthetic member up end to end through the real services: code by Mailpit, consent,
 * date of birth and a profile at `where`. The request context keeps their session cookies.
 */
export async function signUp(
  page: Page,
  request: APIRequestContext,
  options: {
    worker: number;
    /** Members signed up in one test need different last digits, so their codes never cross. */
    lastDigit: number;
    name: string;
    where: { latitude: number; longitude: number };
  },
): Promise<string> {
  const number = syntheticNumber(options.worker, options.lastDigit);
  const sentAt = Date.now();
  const { requestOtp } = await call<{ requestOtp: { challengeId: string } }>(
    request,
    'RequestOtp',
    {
      phone: number,
    },
  );
  await call(request, 'VerifyOtp', {
    challengeId: requestOtp.challengeId,
    code: await codeFor(page, number, sentAt),
  });
  const state = await call<{ currentPolicies: { type: string; version: string }[] }>(
    request,
    'OnboardingState',
  );
  for (const policy of state.currentPolicies.filter((p) => ['TERMS', 'PRIVACY'].includes(p.type))) {
    await call(request, 'RecordConsent', {
      input: { type: policy.type, policyVersion: policy.version, granted: true },
    });
  }
  await call(request, 'SetDateOfBirth', { dateOfBirth: '1992-03-14' });
  await call(request, 'CreateProfile', {
    input: { displayName: options.name, intent: 'DATING', location: options.where },
  });
  const { account } = await call<{ account: { id: string } }>(request, 'Account');
  return account.id;
}
