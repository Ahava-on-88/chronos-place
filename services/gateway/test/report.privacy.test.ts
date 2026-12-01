import { randomUUID } from 'node:crypto';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountStatus, FakeIdentity, GrpcFailure } from './support/fake-identity.js';
import { FakeMatching, FakeModeration } from './support/fake-matching.js';
import { startGateway, type TestGateway } from './support/gateway.js';

/**
 * Report evidence should arrive sealed. The harness plants health text as the "sealed" bytes (an
 * app bug) and checks the gateway never logs it or echoes it in errors (rule 3, ADR-0031).
 */
describe('report privacy at the gateway', () => {
  const privacy = usePrivacyHarness();
  const identity = new FakeIdentity();
  const matching = new FakeMatching();
  const moderation = new FakeModeration();
  const me = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1';
  const KEY_ID = 'mod-1';
  let gateway: TestGateway;

  beforeAll(async () => {
    await Promise.all([identity.start(), matching.start(), moderation.start()]);
    identity.statuses.set(me, AccountStatus.ACCOUNT_STATUS_ACTIVE);
    matching.handlers.set('getMatch', () => ({
      match: {
        matchId: randomUUID(),
        otherAccountId: randomUUID(),
        createdAt: new Date(),
        cursor: '',
      },
    }));
    gateway = await startGateway(identity, {
      matching,
      moderation,
      env: { MODERATION_KEY_ID: KEY_ID, MODERATION_PUBLIC_KEY: 'A'.repeat(43) },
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
    await Promise.all([identity.stop(), matching.stop(), moderation.stop()]);
  });

  it('never logs evidence or echoes it in errors', async () => {
    const health = privacy.markers.healthText();
    const ciphertext = Buffer.from(`${health} `.repeat(4)).toString('base64');
    const send = async (evidence: object) => {
      const response = await fetch(gateway.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `chronos_access=${await identity.token(me)}`,
        },
        body: JSON.stringify({
          query: `mutation($i: ReportInput!) { report(input: $i) { id } }`,
          variables: {
            i: {
              id: randomUUID(),
              matchId: randomUUID(),
              category: 'OUTING_THREAT',
              evidence,
              block: false,
            },
          },
        }),
      });
      privacy.http.record(
        { method: 'POST', url: '/graphql', status: response.status, body: await response.text() },
        { recordRequestUrl: false },
      );
    };
    moderation.handlers.set('submitReport', () => {
      throw new GrpcFailure(status.INTERNAL, 'internal failure');
    });
    await send({ keyId: KEY_ID, ciphertext });
    await send({ keyId: 'other', ciphertext });
    await send({ keyId: KEY_ID, ciphertext: `${ciphertext}*` });
    expect(privacy.http.texts()).toHaveLength(3);
  });
});
