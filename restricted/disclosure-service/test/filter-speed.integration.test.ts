/**
 * M3.4: a filtered feed opens every opted-in candidate's profile, and with keys cached for at most
 * 60 s (spec 4.4) a cold call unwraps each one with KMS. With 10 ms a KMS call, 500 candidates of
 * whom 150 opted in must not wait for those unwraps one after another (150 x 10 ms = 1.5 s).
 *
 * The same filter runs on a service whose unwraps take no time, and the test checks what the KMS
 * delay adds on top. Opened 32 at a time that is about 5 x 10 ms. Comparing the two keeps the test
 * about the code and not about how busy the CI machine is: on shared runners the same call took
 * anywhere from 130 to 470 ms. The feed's 300 ms p95 is measured at seeded scale (M3.2).
 */
import { randomUUID } from 'node:crypto';
import { ConditionStatus, FilterOutcome, Visibility } from '@chronos/contracts/disclosure';
import { runMigrations } from '@chronos/vault-db';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { slowUnwraps, startService, type DisclosureClient } from './support/service.js';

const KMS_MS = 10;
let db: TestDatabase;
let fast: { client: DisclosureClient; stop: () => Promise<void> };
let slow: { client: DisclosureClient; stop: () => Promise<void> };

beforeAll(async () => {
  db = await startTestDatabase();
  await runMigrations(db.url);
  fast = await startService(db.url);
  slow = await startService(db.url, undefined, {}, undefined, slowUnwraps(KMS_MS));
}, 120_000);

afterAll(async () => {
  await fast.stop();
  await slow.stop();
  await db.stop();
});

async function member(code: string, filterOptIn: boolean): Promise<string> {
  const accountId = randomUUID();
  const { client } = fast;
  await call(
    client.upsertHealthProfile({
      accountId,
      profile: { conditions: [{ code, status: ConditionStatus.CONDITION_STATUS_LIVING_WITH }] },
    }),
  );
  await call(
    client.setVisibility({ accountId, visibility: Visibility.VISIBILITY_PROFILE, filterOptIn }),
  );
  return accountId;
}

describe('filter speed with KMS-like key unwraps (M3.4)', () => {
  it('opens 150 opted-in candidates of 500 without waiting on each KMS unwrap in turn', async () => {
    const viewer = await member('asthma', true);
    await call(
      fast.client.setFilterPreferences({ accountId: viewer, wantedConditionCodes: ['t1d'] }),
    );
    const optedIn = [];
    for (let i = 0; i < 150; i += 1)
      optedIn.push(await member(i % 2 === 0 ? 't1d' : 'lupus', true));
    const others = [];
    for (let i = 0; i < 100; i += 1) others.push(await member('t1d', false));
    const unknown = Array.from({ length: 250 }, () => randomUUID());
    const candidates = [...optedIn, ...others, ...unknown];

    const request = { viewerAccountId: viewer, candidateAccountIds: candidates };
    const timed = async (client: DisclosureClient): Promise<number> => {
      const started = performance.now();
      const result = await call(client.filterEligibleSubjects(request));
      const elapsed = performance.now() - started;
      expect(result.outcome).toBe(FilterOutcome.FILTER_OUTCOME_OK);
      expect(result.eligibleAccountIds).toHaveLength(75);
      return elapsed;
    };
    const median = (values: number[]): number => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
    };

    // One untimed call each, so neither side pays for first-call warm-up.
    await timed(fast.client);
    await timed(slow.client);
    // Taken in turns, so a busy moment on the machine lands on both sides.
    const withoutKms: number[] = [];
    const withKms: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      withoutKms.push(await timed(fast.client));
      withKms.push(await timed(slow.client));
    }
    const ms = (values: number[]): string => values.map((t) => String(Math.round(t))).join(', ');
    process.stdout.write(
      `filter of 500 (150 opened): ${ms(withoutKms)} ms without KMS delay, ${ms(withKms)} ms with ${String(KMS_MS)} ms per unwrap\n`,
    );
    // 32 at a time adds about 5 x 10 ms, and a slow CI machine can stretch that a few times over.
    // One at a time would add at least 1.5 s.
    expect(median(withKms) - median(withoutKms)).toBeLessThan(300);
  }, 120_000);
});
