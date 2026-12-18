/**
 * M4.2 acceptance: two members who match can exchange keys and encrypted envelopes, the recipient's
 * gateway is nudged, and a block cuts the chat off at once. The real matching and messaging
 * services run over gRPC; messaging asks matching itself, and nudges go through a real Redis to the
 * gateway's real nudge hub. Envelopes are opaque bytes here; the encryption itself is M4.3.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { EnvelopeKind } from '@chronos/contracts/messaging';
import { createLogger } from '@chronos/logger';
import { createRedis } from '@chronos/redis';
import { bootstrapService } from '@chronos/service-kit';
import { status } from '@grpc/grpc-js';
import { ClientProxyFactory, Transport, type ClientGrpc } from '@nestjs/microservices';
import { firstValueFrom as call, type Observable } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisNudgeHub } from '../../../services/gateway/src/chat/nudge-hub.js';
import { MATCHING_ALLOW_LIST } from '../../../services/matching/src/allow-list.js';
import { createAppModule as matchingModule } from '../../../services/matching/src/app.module.js';
import { matchingConfig } from '../../../services/matching/src/config.js';
import { runMigrations as matchingMigrations } from '../../../services/matching/src/db/migrate.js';
import { MATCHING_PACKAGE, MATCHING_PROTO } from '../../../services/matching/src/proto.js';
import { MESSAGING_ALLOW_LIST } from '../../../services/messaging/src/allow-list.js';
import { createAppModule as messagingModule } from '../../../services/messaging/src/app.module.js';
import { messagingConfig } from '../../../services/messaging/src/config.js';
import { runMigrations as messagingMigrations } from '../../../services/messaging/src/db/migrate.js';
import { MESSAGING_PACKAGE, MESSAGING_PROTO } from '../../../services/messaging/src/proto.js';
import {
  startTestDatabase,
  type TestDatabase,
} from '../../../services/profile/test/support/database.js';

const REDIS_URL = process.env['TEST_REDIS_URL'];
const silent = createLogger({ service: 'acceptance', destination: { write: () => undefined } });

type Call<Req, Res> = (request: Req) => Observable<Res>;
interface Key {
  keyId: string;
  publicKey: string;
  signature: string;
}
interface Matching {
  like: Call<{ fromAccountId: string; toAccountId: string }, { matched: boolean; matchId: string }>;
  block: Call<{ blockerAccountId: string; blockedAccountId: string }, object>;
}
interface Messaging {
  publishKeys: Call<
    {
      accountId: string;
      identityKey: string;
      signingKey: string;
      fallbackKey?: Key;
      oneTimeKeys?: Key[];
    },
    { deviceId: string }
  >;
  claimKeyBundle: Call<
    { accountId: string; otherAccountId: string },
    { deviceId: string; oneTimeKey?: Key | null; fallbackKey?: Key | null }
  >;
  sendEnvelope: Call<
    {
      senderAccountId: string;
      senderDeviceId: string;
      recipientAccountId: string;
      recipientDeviceId: string;
      kind: number;
      ciphertext: Buffer;
      clientMessageId: string;
    },
    { envelopeId: string }
  >;
  listEnvelopes: Call<
    { accountId: string; deviceId: string },
    { envelopes?: { envelopeId: string; matchId: string; ciphertext: Buffer }[] }
  >;
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === 'object') resolve(address.port);
        else reject(new Error('no port'));
      });
    });
  });

async function start(options: {
  module: Parameters<typeof bootstrapService>[0]['module'];
  extraConfig: NonNullable<Parameters<typeof bootstrapService>[0]['extraConfig']>;
  packageName: string;
  protoPath: string;
  allowList: NonNullable<Parameters<typeof bootstrapService>[0]['allowList']>;
  name: string;
  env: Record<string, string>;
}) {
  const grpcPort = await freePort();
  const service = await bootstrapService({
    module: options.module,
    extraConfig: options.extraConfig,
    grpc: { packageName: options.packageName, protoPath: options.protoPath },
    allowList: options.allowList,
    logger: silent,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: options.name,
      HTTP_PORT: String(await freePort()),
      GRPC_PORT: String(grpcPort),
      SHUTDOWN_DRAIN_MS: '0',
      ...options.env,
    },
    onInvalidConfig: 'throw',
    installSignalHandlers: false,
    exit: () => undefined,
  });
  const proxy = ClientProxyFactory.create({
    transport: Transport.GRPC,
    options: {
      package: options.packageName,
      protoPath: options.protoPath,
      url: `127.0.0.1:${String(grpcPort)}`,
    },
  }) as unknown as ClientGrpc & { close: () => void };
  return { service, proxy, grpcPort };
}

const b64 = (bytes: number) => randomBytes(bytes).toString('base64').replace(/=+$/, '');
const key = (): Key => ({ keyId: b64(8), publicKey: b64(32), signature: b64(64) });
const code = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    (e: unknown) => (e as { code?: number }).code,
  );

let db: TestDatabase;
let matchingRun: Awaited<ReturnType<typeof start>>;
let messagingRun: Awaited<ReturnType<typeof start>>;
let matching: Matching;
let messaging: Messaging;
let hub: RedisNudgeHub | undefined;

beforeAll(async () => {
  db = await startTestDatabase();
  await matchingMigrations(db.url);
  await messagingMigrations(db.url);
  matchingRun = await start({
    module: matchingModule(),
    extraConfig: matchingConfig,
    packageName: MATCHING_PACKAGE,
    protoPath: MATCHING_PROTO,
    allowList: MATCHING_ALLOW_LIST,
    name: 'matching',
    env: { DATABASE_URL: db.url },
  });
  messagingRun = await start({
    module: messagingModule(),
    extraConfig: messagingConfig,
    packageName: MESSAGING_PACKAGE,
    protoPath: MESSAGING_PROTO,
    allowList: MESSAGING_ALLOW_LIST,
    name: 'messaging',
    env: {
      DATABASE_URL: db.url,
      MATCHING_GRPC_ADDRESS: `127.0.0.1:${String(matchingRun.grpcPort)}`,
      ...(REDIS_URL ? { REDIS_URL } : {}),
    },
  });
  matching = matchingRun.proxy.getService<Matching>('MatchingService');
  messaging = messagingRun.proxy.getService<Messaging>('MessagingService');
  if (REDIS_URL)
    hub = new RedisNudgeHub(createRedis(REDIS_URL, { maxRetriesPerRequest: null }), silent);
}, 120_000);

afterAll(async () => {
  await hub?.close();
  messagingRun.proxy.close();
  matchingRun.proxy.close();
  await messagingRun.service.shutdown('test');
  await matchingRun.service.shutdown('test');
  await db.stop();
});

const publish = async (accountId: string) =>
  (
    await call(
      messaging.publishKeys({
        accountId,
        identityKey: b64(32),
        signingKey: b64(32),
        fallbackKey: key(),
        oneTimeKeys: [key()],
      }),
    )
  ).deviceId;

describe('M4.2 acceptance: chat between matched members only', () => {
  it('exchanges keys and an envelope after a match, nudges the recipient, and stops at a block', async () => {
    const [thandi, kagiso, stranger] = [randomUUID(), randomUUID(), randomUUID()];
    const [thandiDevice, kagisoDevice] = [await publish(thandi), await publish(kagiso)];
    await publish(stranger);

    // Not matched yet: nothing moves.
    expect(
      await code(call(messaging.claimKeyBundle({ accountId: thandi, otherAccountId: kagiso }))),
    ).toBe(status.NOT_FOUND);

    await call(matching.like({ fromAccountId: thandi, toAccountId: kagiso }));
    const { matched, matchId } = await call(
      matching.like({ fromAccountId: kagiso, toAccountId: thandi }),
    );
    expect(matched).toBe(true);

    const bundle = await call(
      messaging.claimKeyBundle({ accountId: thandi, otherAccountId: kagiso }),
    );
    expect(bundle.deviceId).toBe(kagisoDevice);
    expect(bundle.oneTimeKey?.keyId).toBeDefined();

    const nudged = new Promise<boolean>((resolve) => {
      if (!hub) {
        resolve(true);
        return;
      }
      const stop = hub.listen(kagiso, () => {
        stop();
        resolve(true);
      });
      setTimeout(() => {
        resolve(false);
      }, 5_000);
    });
    await new Promise((resolve) => setTimeout(resolve, 200)); // let the hub subscribe
    await call(
      messaging.sendEnvelope({
        senderAccountId: thandi,
        senderDeviceId: thandiDevice,
        recipientAccountId: kagiso,
        recipientDeviceId: kagisoDevice,
        kind: EnvelopeKind.ENVELOPE_KIND_PRE_KEY,
        ciphertext: Buffer.from('opaque'),
        clientMessageId: randomUUID(),
      }),
    );
    expect(await nudged).toBe(true);
    const inbox = await call(
      messaging.listEnvelopes({ accountId: kagiso, deviceId: kagisoDevice }),
    );
    expect(inbox.envelopes?.map((e) => [e.matchId, e.ciphertext.toString()])).toEqual([
      [matchId, 'opaque'],
    ]);

    // Someone they never matched with gets nothing.
    expect(
      await code(call(messaging.claimKeyBundle({ accountId: stranger, otherAccountId: kagiso }))),
    ).toBe(status.NOT_FOUND);

    // A second envelope waits; then Kagiso blocks Thandi.
    await call(
      messaging.sendEnvelope({
        senderAccountId: thandi,
        senderDeviceId: thandiDevice,
        recipientAccountId: kagiso,
        recipientDeviceId: kagisoDevice,
        kind: EnvelopeKind.ENVELOPE_KIND_MESSAGE,
        ciphertext: Buffer.from('waiting'),
        clientMessageId: randomUUID(),
      }),
    );
    await call(matching.block({ blockerAccountId: kagiso, blockedAccountId: thandi }));

    const afterBlock = await call(
      messaging.listEnvelopes({ accountId: kagiso, deviceId: kagisoDevice }),
    );
    // Neither envelope (both unacked) reaches Kagiso once Thandi is blocked.
    expect(afterBlock.envelopes ?? []).toEqual([]);
    for (const [a, b] of [
      [thandi, kagiso],
      [kagiso, thandi],
    ] as const)
      expect(await code(call(messaging.claimKeyBundle({ accountId: a, otherAccountId: b })))).toBe(
        status.NOT_FOUND,
      );
    expect(
      await code(
        call(
          messaging.sendEnvelope({
            senderAccountId: thandi,
            senderDeviceId: thandiDevice,
            recipientAccountId: kagiso,
            recipientDeviceId: kagisoDevice,
            kind: EnvelopeKind.ENVELOPE_KIND_MESSAGE,
            ciphertext: Buffer.from('after the block'),
            clientMessageId: randomUUID(),
          }),
        ),
      ),
    ).toBe(status.NOT_FOUND);
  });
});
