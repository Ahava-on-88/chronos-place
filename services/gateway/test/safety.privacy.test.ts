import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountStatus, FakeIdentity, GrpcFailure } from './support/fake-identity.js';
import { FakeSafety } from './support/fake-matching.js';
import { startGateway, type TestGateway } from './support/gateway.js';

/**
 * A trusted contact's name and address, the member's name and the plans are personal data, and
 * plans may mention anything. The harness plants markers in them and checks the gateway never
 * logs them or echoes them in errors, whether the safety service fails or the input is refused.
 */
describe('date safety privacy at the gateway', () => {
  const privacy = usePrivacyHarness();
  const identity = new FakeIdentity();
  const safety = new FakeSafety();
  const me = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f2';
  let gateway: TestGateway;

  beforeAll(async () => {
    await Promise.all([identity.start(), safety.start()]);
    identity.statuses.set(me, AccountStatus.ACCOUNT_STATUS_ACTIVE);
    for (const method of ['setTrustedContact', 'startCheckIn', 'confirmTrustedContact'])
      safety.handlers.set(method, () => {
        throw new GrpcFailure(status.INTERNAL, 'internal failure');
      });
    gateway = await startGateway(identity, {
      safety,
      logger: createLogger({
        service: 'gateway',
        level: 'trace',
        destination: {
          write: (line: string) => {
            privacy.logs.destination.write(line);
          },
        },
      }),
    });
  });
  afterAll(async () => {
    await gateway.service.shutdown('test');
    await Promise.all([identity.stop(), safety.stop()]);
  });

  it('never logs contact details, names or plans, or echoes them in errors', async () => {
    const send = async (query: string, variables: object, signedIn = true) => {
      const response = await fetch(gateway.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(signedIn ? { cookie: `chronos_access=${await identity.token(me)}` } : {}),
        },
        body: JSON.stringify({ query, variables }),
      });
      privacy.http.record(
        { method: 'POST', url: '/graphql', status: response.status, body: await response.text() },
        { recordRequestUrl: false },
      );
    };
    const SET = `mutation($i: TrustedContactInput!) { setTrustedContact(input: $i) { name } }`;
    const START = `mutation($i: CheckInInput!) { startCheckIn(input: $i) { id } }`;
    const contact = {
      name: privacy.markers.healthText(),
      email: privacy.markers.email(),
      yourName: privacy.markers.healthText(),
    };
    const dueAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    await send(SET, { i: contact });
    await send(SET, {
      i: { ...contact, name: `${privacy.markers.healthText()}${'x'.repeat(80)}` },
    });
    await send(START, { i: { dueAt, plans: privacy.markers.healthText(), sharePlansNow: true } });
    await send(START, { i: { dueAt, plans: `${privacy.markers.healthText()}${'x'.repeat(600)}` } });
    await send(
      `mutation($c: String!) { confirmTrustedContact(linkCode: $c) { memberName } }`,
      { c: privacy.markers.secret() },
      false,
    );
    expect(privacy.http.texts()).toHaveLength(5);
  });
});
