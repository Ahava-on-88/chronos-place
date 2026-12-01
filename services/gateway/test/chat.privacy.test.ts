import { randomUUID } from 'node:crypto';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NudgeHub } from '../src/chat/nudge-hub.js';
import { AccountStatus, FakeIdentity, GrpcFailure } from './support/fake-identity.js';
import { FakeMatching, FakeMessaging } from './support/fake-matching.js';
import { startGateway, type TestGateway } from './support/gateway.js';

/**
 * Members will write about their health in chat. The gateway passes ciphertext through to the
 * messaging service and back to the recipient, and must never log it, or echo it (or keys) in an
 * error (CLAUDE.md rule 3, ADR-0029 i). The worst case is planted: the "ciphertext" is synthetic
 * health text, base64-encoded as a client would send it.
 */
describe('chat privacy at the gateway', () => {
  const privacy = usePrivacyHarness();
  const identity = new FakeIdentity();
  const matching = new FakeMatching();
  const messaging = new FakeMessaging();
  const member = 'cccccccc-cccc-4ccc-8ccc-0000000000f1';
  const other = 'cccccccc-cccc-4ccc-8ccc-0000000000f2';
  const MATCH = 'eeeeeeee-eeee-4eee-8eee-0000000000f1';
  let gateway: TestGateway;

  beforeAll(async () => {
    await Promise.all([identity.start(), matching.start(), messaging.start()]);
    identity.statuses.set(member, AccountStatus.ACCOUNT_STATUS_ACTIVE);
    identity.verified.add(member);
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: other, createdAt: new Date(), cursor: '' },
    }));
    gateway = await startGateway(identity, {
      matching,
      messaging,
      nudges: new NudgeHub(),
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
    await Promise.all([identity.stop(), matching.stop(), messaging.stop()]);
  });

  it('never logs message content or echoes it, or keys, in errors', async () => {
    const health = privacy.markers.healthText();
    const ciphertext = Buffer.from(`I live with ${health}`).toString('base64');
    const send = async (query: string, variables: object) => {
      const response = await fetch(gateway.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `chronos_access=${await identity.token(member)}`,
        },
        body: JSON.stringify({ query, variables }),
      });
      const body = await response.text();
      // Successful lists return ciphertext to its recipient by design; errors must never carry it.
      if (body.includes('"errors"'))
        privacy.http.record(
          { method: 'POST', url: '/graphql', status: response.status, body },
          { recordRequestUrl: false },
        );
      return body;
    };
    const SEND = `mutation($i: ChatEnvelopeInput!) { sendChatEnvelope(input: $i) { id } }`;
    const input = () => ({
      matchId: MATCH,
      deviceId: 'dddddddd-dddd-4ddd-8ddd-0000000000f1',
      recipientDeviceId: 'dddddddd-dddd-4ddd-8ddd-0000000000f2',
      kind: 'MESSAGE',
      ciphertext,
      clientMessageId: randomUUID(),
    });

    messaging.handlers.set('sendEnvelope', () => ({ envelopeId: 'e-1', sentAt: new Date() }));
    await send(SEND, { i: input() });
    messaging.handlers.set('sendEnvelope', () => {
      throw new GrpcFailure(status.INTERNAL, 'internal failure');
    });
    await send(SEND, { i: input() });
    messaging.handlers.set('sendEnvelope', () => {
      throw new GrpcFailure(status.FAILED_PRECONDITION, 'That device is no longer current.');
    });
    await send(SEND, { i: input() });
    // Malformed input carrying the content in other fields: refused without echoing it.
    await send(SEND, { i: { ...input(), kind: health } });
    await send(SEND, { i: { ...input(), ciphertext: `${ciphertext}*` } });
    await send(`mutation($i: ChatKeysInput!) { publishChatKeys(input: $i) { deviceId } }`, {
      i: { identityKey: health, signingKey: health },
    });

    expect(privacy.http.texts().length).toBeGreaterThanOrEqual(5);
  });
});
