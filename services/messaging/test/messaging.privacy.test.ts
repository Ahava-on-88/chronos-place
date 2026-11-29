import { randomUUID } from 'node:crypto';
import { chatNudgeSchema } from '@chronos/contracts/chat';
import { createEvent } from '@chronos/contracts/events';
import { EnvelopeKind } from '@chronos/contracts/messaging';
import { createLogger } from '@chronos/logger';
import { usePrivacyHarness } from '@chronos/privacy-harness/vitest';
import { firstValueFrom as call } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { startTestDatabase, type TestDatabase } from './support/database.js';
import { deviceKeys, member, oneTimeKeys, signedKey } from './support/keys.js';
import { startService } from './support/service.js';

/**
 * The relay holds what members write, encrypted, and must never let it out (CLAUDE.md rule 3,
 * ADR-0029 i). Members will write about their health in chat, so the harness plants synthetic
 * health text as message content (here unencrypted, the worst case) and in malformed input, and
 * fails if a log line, event, gRPC error or nudge carries it in any encoding.
 */
describe('messaging privacy', () => {
  const privacy = usePrivacyHarness();
  let db: TestDatabase;
  let service: Awaited<ReturnType<typeof startService>>;

  beforeAll(async () => {
    db = await startTestDatabase();
    await runMigrations(db.url);
    service = await startService(db.url, {
      logger: createLogger({
        service: 'messaging',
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
    await service.stop();
    await db.stop();
  });

  it('never logs, publishes, nudges or echoes message content or keys', async () => {
    const [a, b] = [member(), member()];
    const matchId = randomUUID();
    service.relationships.match(a, b, matchId);
    const publish = (accountId: string) =>
      call(
        service.client.publishKeys({
          accountId,
          ...deviceKeys(),
          fallbackKey: signedKey(),
          oneTimeKeys: oneTimeKeys(1),
        }),
      );
    const [da, dbDevice] = [await publish(a), await publish(b)];
    const health = privacy.markers.healthText();
    const content = Buffer.from(`I live with ${health}`, 'utf8');
    const send = (extra: object = {}) =>
      call(
        service.client.sendEnvelope({
          senderAccountId: a,
          senderDeviceId: da.deviceId,
          recipientAccountId: b,
          recipientDeviceId: dbDevice.deviceId,
          kind: EnvelopeKind.ENVELOPE_KIND_MESSAGE,
          ciphertext: content,
          clientMessageId: randomUUID(),
          ...extra,
        }),
      );
    const failing = (work: Promise<unknown>) =>
      work.then(
        () => undefined,
        (err: unknown) => {
          privacy.grpc.recordError(err);
        },
      );

    await send();
    await call(service.client.claimKeyBundle({ accountId: a, otherAccountId: b }));
    // Failures: wrong device, too large, not matched, malformed keys carrying the marker.
    await failing(send({ recipientDeviceId: randomUUID() }));
    await failing(send({ ciphertext: Buffer.concat([content, Buffer.alloc(64 * 1024)]) }));
    await failing(send({ recipientAccountId: member() }));
    await failing(
      call(service.client.publishKeys({ accountId: a, identityKey: health, signingKey: health })),
    );
    const inbox = await call(
      service.client.listEnvelopes({ accountId: b, deviceId: dbDevice.deviceId }),
    );
    expect(inbox.envelopes?.[0]?.ciphertext.toString('utf8')).toContain(health);

    service.relationships.block(b, a);
    await send().catch(() => undefined);
    await service.bus.publish(
      'block.created',
      a,
      createEvent('block.created', 'matching', { blockerId: b, blockedId: a }),
    );
    await service.bus.publish(
      'account.erasure_requested',
      a,
      createEvent('account.erasure_requested', 'identity', {
        accountId: a,
        requestedAt: new Date().toISOString(),
      }),
    );
    await service.bus.drain();
    await new Promise((resolve) => setTimeout(resolve, 1_500)); // let the outbox relay run

    for (const { topic, key, event } of service.bus.published)
      privacy.events.publish(topic, event, key);
    // Nudges name the recipient only, exactly as the shared schema allows.
    for (const accountId of service.nudges.sent)
      expect(chatNudgeSchema.parse({ accountId })).toEqual({ accountId });

    expect(privacy.logs.texts().length).toBeGreaterThan(0);
    expect(service.bus.published.map((p) => p.topic)).toContain('account.erasure_confirmed');
  });
});
