import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountStatus, FakeIdentity, GrpcFailure } from './support/fake-identity.js';
import { FakeSafety } from './support/fake-matching.js';
import { codes, gql, startGateway, type TestGateway } from './support/gateway.js';

const identity = new FakeIdentity();
const safety = new FakeSafety();
let gateway: TestGateway;
let n = 0;
const AGREED = new Date(1766000000 * 1000);
const DUE = new Date(Date.now() + 2 * 60 * 60 * 1000);
const LINK_CODE = 'A'.repeat(43);

const member = () => {
  n += 1;
  const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
  identity.statuses.set(id, AccountStatus.ACCOUNT_STATUS_ACTIVE);
  return id;
};
const as = async (id: string) => ({ cookie: `chronos_access=${await identity.token(id)}` });
const lastCall = (method: string) => safety.calls.filter((c) => c.method === method).at(-1);

const SAFETY = `{ dateSafety { trustedContact { name emailHint confirmed confirmedAt } checkIn { id dueAt plans alertedAt } } }`;
const SET = `mutation($i: TrustedContactInput!) { setTrustedContact(input: $i) { name emailHint confirmed } }`;
const CONFIRM = `mutation($c: String!) { confirmTrustedContact(linkCode: $c) { memberName } }`;
const START = `mutation($i: CheckInInput!) { startCheckIn(input: $i) { id dueAt plans alertedAt } }`;

beforeAll(async () => {
  await Promise.all([identity.start(), safety.start()]);
  gateway = await startGateway(identity, { safety });
});
beforeEach(() => {
  safety.calls.length = 0;
  safety.handlers.clear();
});
afterAll(async () => {
  await gateway.service.shutdown('test');
  await Promise.all([identity.stop(), safety.stop()]);
});

describe('date safety (M5.7, ADR-0034)', () => {
  it('shows the contact and the open check-in, with a hint of the address only', async () => {
    const id = member();
    safety.handlers.set('getSafety', () => ({
      contact: { name: 'Lerato', emailHint: 'l***@example.test', confirmedAt: AGREED },
      checkIn: { id: 'c1', dueAt: DUE, details: 'Coffee in Rosebank' },
    }));
    const response = await gql(gateway.url, SAFETY, await as(id));
    expect(response.body.data).toEqual({
      dateSafety: {
        trustedContact: {
          name: 'Lerato',
          emailHint: 'l***@example.test',
          confirmed: true,
          confirmedAt: AGREED.toISOString(),
        },
        checkIn: {
          id: 'c1',
          dueAt: DUE.toISOString(),
          plans: 'Coffee in Rosebank',
          alertedAt: null,
        },
      },
    });
    expect(lastCall('getSafety')?.request).toEqual({ accountId: id });
  });

  it('sets a contact for the signed-in member only', async () => {
    const id = member();
    safety.handlers.set('setTrustedContact', () => ({
      contact: { name: 'Lerato', emailHint: 'l***@example.test' },
    }));
    const variables = { i: { name: 'Lerato', email: 'lerato@example.test', yourName: 'Sam' } };
    const response = await gql(gateway.url, SET, { variables, ...(await as(id)) });
    expect(response.body.data).toEqual({
      setTrustedContact: { name: 'Lerato', emailHint: 'l***@example.test', confirmed: false },
    });
    expect(lastCall('setTrustedContact')?.request).toMatchObject({
      accountId: id,
      contactName: 'Lerato',
      contactEmail: 'lerato@example.test',
      memberName: 'Sam',
    });
    expect(codes(await gql(gateway.url, SET, { variables }))).toEqual(['UNAUTHENTICATED']);
  });

  it('passes on the daily invitation limit', async () => {
    safety.handlers.set('setTrustedContact', () => {
      throw new GrpcFailure(status.RESOURCE_EXHAUSTED, 'Too many invitations today.');
    });
    const variables = { i: { name: 'Lerato', email: 'lerato@example.test', yourName: 'Sam' } };
    expect(codes(await gql(gateway.url, SET, { variables, ...(await as(member())) }))).toEqual([
      'RATE_LIMITED',
    ]);
  });

  it('lets a contact agree without signing in, and says when a link is no good', async () => {
    safety.handlers.set('confirmTrustedContact', () => ({ memberName: 'Sam' }));
    const ok = await gql(gateway.url, CONFIRM, { variables: { c: LINK_CODE } });
    expect(ok.body.data).toEqual({ confirmTrustedContact: { memberName: 'Sam' } });
    expect(lastCall('confirmTrustedContact')?.request).toEqual({ token: LINK_CODE });

    expect(codes(await gql(gateway.url, CONFIRM, { variables: { c: 'short' } }))).toEqual([
      'NOT_FOUND',
    ]);
    safety.handlers.set('confirmTrustedContact', () => {
      throw new GrpcFailure(status.NOT_FOUND, 'Link not found.');
    });
    expect(codes(await gql(gateway.url, CONFIRM, { variables: { c: LINK_CODE } }))).toEqual([
      'NOT_FOUND',
    ]);
  });

  it('starts a check-in with the time on the wire as a Timestamp', async () => {
    const id = member();
    safety.handlers.set('startCheckIn', (r) => ({
      checkIn: { id: 'c2', dueAt: DUE, details: r['details'] },
    }));
    const variables = {
      i: { dueAt: DUE.toISOString(), plans: 'Dinner in Melville', sharePlansNow: true },
    };
    const response = await gql(gateway.url, START, { variables, ...(await as(id)) });
    expect(response.body.data).toEqual({
      startCheckIn: {
        id: 'c2',
        dueAt: DUE.toISOString(),
        plans: 'Dinner in Melville',
        alertedAt: null,
      },
    });
    expect(lastCall('startCheckIn')?.request).toMatchObject({
      accountId: id,
      dueAt: DUE,
      details: 'Dinner in Melville',
      shareNow: true,
    });
  });

  it('explains why a check-in cannot start', async () => {
    const variables = { i: { dueAt: DUE.toISOString() } };
    safety.handlers.set('startCheckIn', () => {
      throw new GrpcFailure(status.FAILED_PRECONDITION, 'No trusted contact has agreed yet.');
    });
    expect(codes(await gql(gateway.url, START, { variables, ...(await as(member())) }))).toEqual([
      'FAILED_PRECONDITION',
    ]);
    safety.handlers.set('startCheckIn', () => {
      throw new GrpcFailure(status.ALREADY_EXISTS, 'A check-in is already open.');
    });
    expect(codes(await gql(gateway.url, START, { variables, ...(await as(member())) }))).toEqual([
      'CONFLICT',
    ]);
    expect(
      codes(
        await gql(gateway.url, START, {
          variables: { i: { dueAt: 'tonight' } },
          ...(await as(member())),
        }),
      ),
    ).toEqual(['BAD_USER_INPUT']);
  });

  it('checks in, cancels and removes the contact for the signed-in member', async () => {
    const id = member();
    for (const method of ['checkInSafe', 'cancelCheckIn', 'removeTrustedContact'])
      safety.handlers.set(method, () => ({}));
    const response = await gql(
      gateway.url,
      `mutation { checkInSafe cancelCheckIn removeTrustedContact }`,
      await as(id),
    );
    expect(response.body.data).toEqual({
      checkInSafe: true,
      cancelCheckIn: true,
      removeTrustedContact: true,
    });
    for (const method of ['checkInSafe', 'cancelCheckIn', 'removeTrustedContact'])
      expect(lastCall(method)?.request).toEqual({ accountId: id });
    expect(codes(await gql(gateway.url, `mutation { checkInSafe }`))).toEqual(['UNAUTHENTICATED']);
  });
});
