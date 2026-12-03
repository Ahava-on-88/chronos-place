import { randomBytes, randomUUID } from 'node:crypto';
import { ReportCategory } from '@chronos/contracts/moderation';
import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountStatus, FakeIdentity, GrpcFailure } from './support/fake-identity.js';
import { FakeMatching, FakeModeration } from './support/fake-matching.js';
import { codes, gql, startGateway, type TestGateway } from './support/gateway.js';

const identity = new FakeIdentity();
const matching = new FakeMatching();
const moderation = new FakeModeration();
let gateway: TestGateway;
let n = 0;
const KEY = {
  keyId: 'mod-2026-1',
  publicKey: randomBytes(32).toString('base64').replace(/=+$/, ''),
};
const MATCH = 'eeeeeeee-eeee-4eee-8eee-0000000000d1';
const AT = new Date(1764500000 * 1000);

const member = (verified = false) => {
  n += 1;
  const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
  identity.statuses.set(id, AccountStatus.ACCOUNT_STATUS_ACTIVE);
  if (verified) identity.verified.add(id);
  return id;
};
const as = async (id: string) => ({ cookie: `chronos_access=${await identity.token(id)}` });
const REPORT = `mutation($i: ReportInput!) { report(input: $i) { id status createdAt } }`;
const sealed = (bytes = 200) => ({
  keyId: KEY.keyId,
  ciphertext: randomBytes(bytes).toString('base64'),
});
const reportInput = (extra: object = {}) => ({
  id: randomUUID(),
  matchId: MATCH,
  category: 'OUTING_THREAT',
  evidence: sealed(),
  block: false,
  ...extra,
});

beforeAll(async () => {
  await Promise.all([identity.start(), matching.start(), moderation.start()]);
  gateway = await startGateway(identity, {
    matching,
    moderation,
    env: { MODERATION_KEY_ID: KEY.keyId, MODERATION_PUBLIC_KEY: KEY.publicKey },
  });
});
beforeEach(() => {
  matching.calls.length = 0;
  moderation.calls.length = 0;
  matching.handlers.clear();
  moderation.handlers.clear();
});
afterAll(async () => {
  await gateway.service.shutdown('test');
  await Promise.all([identity.stop(), matching.stop(), moderation.stop()]);
});

const matched = (them: string) => {
  matching.handlers.set('getReportableMatch', () => ({ otherAccountId: them }));
  matching.handlers.set('block', () => ({}));
  moderation.handlers.set('submitReport', (r) => ({
    reportId: r['reportId'],
    status: 1,
    createdAt: AT,
  }));
};

describe('reports (ADR-0031)', () => {
  it('serves the moderation key to signed-in members', async () => {
    const response = await gql(
      gateway.url,
      `{ moderationKey { keyId publicKey } }`,
      await as(member()),
    );
    expect(response.body.data).toEqual({ moderationKey: KEY });
    expect(codes(await gql(gateway.url, `{ moderationKey { keyId } }`))).toEqual([
      'UNAUTHENTICATED',
    ]);
  });

  it('takes a report without the selfie check, passing sealed bytes through unopened', async () => {
    const [me, them] = [member(false), member()];
    matched(them);
    const input = reportInput();
    const response = await gql(gateway.url, REPORT, { ...(await as(me)), variables: { i: input } });
    expect(response.body.data).toEqual({
      report: { id: input.id, status: 'RECEIVED', createdAt: AT.toISOString() },
    });
    const request = moderation.calls[0]?.request;
    expect(request).toMatchObject({
      reportId: input.id,
      reporterAccountId: me,
      subjectAccountId: them,
      matchId: MATCH,
      category: ReportCategory.REPORT_CATEGORY_OUTING_THREAT,
    });
    const evidence = request?.['evidence'] as { keyId: string; ciphertext: Uint8Array };
    expect(evidence.keyId).toBe(KEY.keyId);
    expect(Buffer.from(evidence.ciphertext).toString('base64')).toBe(input.evidence.ciphertext);
    expect(matching.calls.map((c) => c.method)).toEqual(['getReportableMatch']);
  });

  it('blocks after the report is stored, when asked', async () => {
    const [me, them] = [member(), member()];
    matched(them);
    await gql(gateway.url, REPORT, {
      ...(await as(me)),
      variables: { i: reportInput({ block: true, evidence: null }) },
    });
    expect(moderation.calls.map((c) => c.method)).toEqual(['submitReport']);
    expect(matching.calls.map((c) => [c.method, c.request])).toEqual([
      ['getReportableMatch', { accountId: me, matchId: MATCH }],
      ['block', { blockerAccountId: me, blockedAccountId: them }],
    ]);
  });

  it('refuses evidence sealed to another key, too small or too large, before anyone is called', async () => {
    const me = member();
    for (const evidence of [
      { keyId: 'old-key', ciphertext: randomBytes(100).toString('base64') },
      sealed(20),
      sealed(256 * 1024 + 1),
      { keyId: KEY.keyId, ciphertext: 'not base64!' },
    ]) {
      const response = await gql(gateway.url, REPORT, {
        ...(await as(me)),
        variables: { i: reportInput({ evidence }) },
      });
      expect(codes(response)).toEqual(['BAD_USER_INPUT']);
    }
    expect([...moderation.calls, ...matching.calls]).toEqual([]);
  });

  it('only reports a match the member is in', async () => {
    matching.handlers.set('getReportableMatch', () => {
      throw new GrpcFailure(status.NOT_FOUND, 'Match not found.');
    });
    const response = await gql(gateway.url, REPORT, {
      ...(await as(member())),
      variables: { i: reportInput() },
    });
    expect(codes(response)).toEqual(['NOT_FOUND']);
    expect(moderation.calls).toEqual([]);
  });

  it('allows 10 reports an hour per member, with the approved message', async () => {
    const [me, them] = [member(), member()];
    matched(them);
    const cookie = await as(me);
    for (let i = 0; i < 10; i += 1) {
      const ok = await gql(gateway.url, REPORT, { ...cookie, variables: { i: reportInput() } });
      expect(ok.body.errors).toBeUndefined();
    }
    const over = await gql(gateway.url, REPORT, { ...cookie, variables: { i: reportInput() } });
    expect(codes(over)).toEqual(['RATE_LIMITED']);
    expect(over.body.errors?.[0]?.message).toBe(
      "You've sent a lot of reports recently. Try again later.",
    );
  });
});

describe('reporting after a match ends (ADR-0031 i)', () => {
  it('takes a report about an ended match, found through the reportable lookup', async () => {
    const [me, them] = [member(), member()];
    matched(them);
    const response = await gql(gateway.url, REPORT, {
      ...(await as(me)),
      variables: { i: reportInput() },
    });
    expect(response.body.errors).toBeUndefined();
    expect(matching.calls.map((c) => [c.method, c.request])).toEqual([
      ['getReportableMatch', { accountId: me, matchId: MATCH }],
    ]);
    expect(moderation.calls[0]?.request).toMatchObject({ subjectAccountId: them });
  });
});
