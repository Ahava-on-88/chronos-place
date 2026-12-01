import { randomBytes, randomUUID } from 'node:crypto';
import { EnvelopeKind } from '@chronos/contracts/messaging';
import { status } from '@grpc/grpc-js';
import { createClient } from 'graphql-ws';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { CHAT_SOCKET_PATH } from '../src/chat/chat-socket.js';
import { NudgeHub } from '../src/chat/nudge-hub.js';
import { AccountStatus, FakeIdentity, GrpcFailure } from './support/fake-identity.js';
import { FakeMatching, FakeMessaging } from './support/fake-matching.js';
import { codes, gql, startGateway, type TestGateway } from './support/gateway.js';

const identity = new FakeIdentity();
const matching = new FakeMatching();
const messaging = new FakeMessaging();
const nudges = new NudgeHub();
let gateway: TestGateway;
let n = 0;
const ORIGIN = 'http://localhost:3000';

const member = (verified = true) => {
  n += 1;
  const id = `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
  identity.statuses.set(id, AccountStatus.ACCOUNT_STATUS_ACTIVE);
  if (verified) identity.verified.add(id);
  return id;
};
const cookieOf = async (id: string) => `chronos_access=${await identity.token(id)}`;
const as = async (id: string) => ({ cookie: await cookieOf(id) });
const calls = (method: string) => messaging.calls.filter((c) => c.method === method);
const b64 = (bytes: number) => randomBytes(bytes).toString('base64').replace(/=+$/, '');
const key = () => ({ keyId: b64(8), publicKey: b64(32), signature: b64(64) });
const MATCH = 'eeeeeeee-eeee-4eee-8eee-0000000000c1';
const DEVICE = 'dddddddd-dddd-4ddd-8ddd-0000000000c1';
const THEIR_DEVICE = 'dddddddd-dddd-4ddd-8ddd-0000000000c2';
const AT = new Date(1764400000 * 1000);

beforeAll(async () => {
  await Promise.all([identity.start(), matching.start(), messaging.start()]);
  gateway = await startGateway(identity, { matching, messaging, nudges });
});

beforeEach(() => {
  messaging.calls.length = 0;
  matching.calls.length = 0;
  messaging.handlers.clear();
  matching.handlers.clear();
});

afterAll(async () => {
  await gateway.service.shutdown('test');
  await Promise.all([identity.stop(), matching.stop(), messaging.stop()]);
});

const PUBLISH = `mutation($i: ChatKeysInput!) { publishChatKeys(input: $i) { deviceId oneTimeKeyCount replaced } }`;
const CLAIM = `mutation($m: ID!) { claimChatKeys(matchId: $m) { deviceId identityKey signingKey oneTimeKey { keyId publicKey signature } fallbackKey { keyId publicKey signature } } }`;
const SEND = `mutation($i: ChatEnvelopeInput!) { sendChatEnvelope(input: $i) { id sentAt } }`;
const LIST = `query($d: ID!, $after: String) { chatEnvelopes(deviceId: $d, after: $after) { edges { cursor node { id matchId senderDeviceId kind ciphertext sentAt } } pageInfo { endCursor hasNextPage } } }`;
const ACK = `mutation($d: ID!, $ids: [ID!]!) { ackChatEnvelopes(deviceId: $d, envelopeIds: $ids) }`;

const sendInput = (extra: object = {}) => ({
  matchId: MATCH,
  deviceId: DEVICE,
  recipientDeviceId: THEIR_DEVICE,
  kind: 'PRE_KEY',
  ciphertext: Buffer.from('opaque bytes').toString('base64'),
  clientMessageId: randomUUID(),
  ...extra,
});

describe('chat over HTTP', () => {
  it('is closed until the selfie check has passed', async () => {
    const unverified = member(false);
    for (const [query, variables] of [
      [PUBLISH, { i: { identityKey: b64(32), signingKey: b64(32) } }],
      [CLAIM, { m: MATCH }],
      [SEND, { i: sendInput() }],
      [LIST, { d: DEVICE }],
      [ACK, { d: DEVICE, ids: [] }],
    ] as const) {
      const response = await gql(gateway.url, query, { ...(await as(unverified)), variables });
      expect(codes(response), query).toEqual(['VERIFICATION_REQUIRED']);
    }
    expect(messaging.calls).toEqual([]);
  });

  it('publishes keys for the signed-in member only', async () => {
    const me = member();
    messaging.handlers.set('publishKeys', () => ({
      deviceId: DEVICE,
      oneTimeKeyCount: 1,
      deviceReplaced: true,
    }));
    const input = {
      identityKey: b64(32),
      signingKey: b64(32),
      fallbackKey: key(),
      oneTimeKeys: [key()],
    };
    const response = await gql(gateway.url, PUBLISH, {
      ...(await as(me)),
      variables: { i: input },
    });
    expect(response.body.data).toEqual({
      publishChatKeys: { deviceId: DEVICE, oneTimeKeyCount: 1, replaced: true },
    });
    expect(calls('publishKeys')[0]?.request).toMatchObject({ accountId: me, ...input });

    const bad = await gql(gateway.url, PUBLISH, {
      ...(await as(me)),
      variables: { i: { identityKey: 'not base64', signingKey: b64(32) } },
    });
    expect(codes(bad)).toEqual(['BAD_USER_INPUT']);
  });

  it('claims keys through a match the member is in, with one answer for every refusal', async () => {
    const [me, them] = [member(), member()];
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: them, createdAt: AT, cursor: '' },
    }));
    const bundle = {
      deviceId: THEIR_DEVICE,
      identityKey: b64(32),
      signingKey: b64(32),
      fallbackKey: key(),
    };
    messaging.handlers.set('claimKeyBundle', () => bundle);
    const ok = await gql(gateway.url, CLAIM, { ...(await as(me)), variables: { m: MATCH } });
    expect(ok.body.data).toEqual({ claimChatKeys: { ...bundle, oneTimeKey: null } });
    expect(calls('claimKeyBundle')[0]?.request).toEqual({ accountId: me, otherAccountId: them });
    expect(ok.headers.get('cache-control')).toBe('no-store');

    // Not their match, and blocked or no device: the same answer.
    matching.handlers.set('getMatch', () => {
      throw new GrpcFailure(status.NOT_FOUND, 'Match not found.');
    });
    const notMatch = await gql(gateway.url, CLAIM, { ...(await as(me)), variables: { m: MATCH } });
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: them, createdAt: AT, cursor: '' },
    }));
    messaging.handlers.set('claimKeyBundle', () => {
      throw new GrpcFailure(status.NOT_FOUND, 'That chat is not available.');
    });
    const blocked = await gql(gateway.url, CLAIM, { ...(await as(me)), variables: { m: MATCH } });
    expect(codes(notMatch)).toEqual(['NOT_FOUND']);
    expect(blocked.body.errors?.[0]).toEqual(notMatch.body.errors?.[0]);
  });

  it('sends base64 ciphertext as bytes to the other member in the match', async () => {
    const [me, them] = [member(), member()];
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: them, createdAt: AT, cursor: '' },
    }));
    messaging.handlers.set('sendEnvelope', () => ({ envelopeId: 'e-1', sentAt: AT }));
    const input = sendInput();
    const response = await gql(gateway.url, SEND, { ...(await as(me)), variables: { i: input } });
    expect(response.body.data).toEqual({
      sendChatEnvelope: { id: 'e-1', sentAt: AT.toISOString() },
    });
    const request = calls('sendEnvelope')[0]?.request;
    expect(request).toMatchObject({
      senderAccountId: me,
      senderDeviceId: DEVICE,
      recipientAccountId: them,
      recipientDeviceId: THEIR_DEVICE,
      kind: EnvelopeKind.ENVELOPE_KIND_PRE_KEY,
      clientMessageId: input.clientMessageId,
    });
    expect(Buffer.from(request?.['ciphertext'] as Uint8Array).toString()).toBe('opaque bytes');
  });

  it('refuses oversized or malformed ciphertext before calling anyone', async () => {
    const me = member();
    for (const ciphertext of ['', 'not*base64', Buffer.alloc(64 * 1024 + 1).toString('base64')]) {
      const response = await gql(gateway.url, SEND, {
        ...(await as(me)),
        variables: { i: sendInput({ ciphertext }) },
      });
      expect(codes(response)).toEqual(['BAD_USER_INPUT']);
    }
    expect(messaging.calls).toEqual([]);
  });

  it('tells the app when the other device changed', async () => {
    const [me, them] = [member(), member()];
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: them, createdAt: AT, cursor: '' },
    }));
    messaging.handlers.set('sendEnvelope', () => {
      throw new GrpcFailure(status.FAILED_PRECONDITION, 'That device is no longer current.');
    });
    const response = await gql(gateway.url, SEND, {
      ...(await as(me)),
      variables: { i: sendInput() },
    });
    expect(codes(response)).toEqual(['CHAT_DEVICE_CHANGED']);
  });

  it('allows 30 sends a minute per member', async () => {
    const [me, them] = [member(), member()];
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: them, createdAt: AT, cursor: '' },
    }));
    messaging.handlers.set('sendEnvelope', () => ({ envelopeId: 'e', sentAt: AT }));
    const cookie = await as(me);
    for (let i = 0; i < 30; i += 1) {
      const ok = await gql(gateway.url, SEND, { ...cookie, variables: { i: sendInput() } });
      expect(ok.body.errors).toBeUndefined();
    }
    const over = await gql(gateway.url, SEND, { ...cookie, variables: { i: sendInput() } });
    expect(codes(over)).toEqual(['RATE_LIMITED']);
    expect(over.body.errors?.[0]?.message).toBe(
      "You're sending messages very quickly. Please wait a moment.",
    );
  });

  it('lists envelopes as base64, then acks them', async () => {
    const me = member();
    messaging.handlers.set('listEnvelopes', () => ({
      envelopes: [
        {
          envelopeId: 'e-1',
          matchId: MATCH,
          senderDeviceId: THEIR_DEVICE,
          kind: EnvelopeKind.ENVELOPE_KIND_MESSAGE,
          ciphertext: Buffer.from([0, 255, 1]),
          sentAt: AT,
        },
      ],
      nextPageToken: 'next',
    }));
    messaging.handlers.set('ackEnvelopes', () => ({ deleted: 1 }));
    const list = await gql(gateway.url, LIST, { ...(await as(me)), variables: { d: DEVICE } });
    expect(list.body.data).toEqual({
      chatEnvelopes: {
        edges: [
          {
            cursor: 'e-1',
            node: {
              id: 'e-1',
              matchId: MATCH,
              senderDeviceId: THEIR_DEVICE,
              kind: 'MESSAGE',
              ciphertext: Buffer.from([0, 255, 1]).toString('base64'),
              sentAt: AT.toISOString(),
            },
          },
        ],
        pageInfo: { endCursor: 'next', hasNextPage: true },
      },
    });
    expect(list.headers.get('cache-control')).toBe('no-store');
    expect(calls('listEnvelopes')[0]?.request).toMatchObject({ accountId: me, deviceId: DEVICE });
    const ack = await gql(gateway.url, ACK, {
      ...(await as(me)),
      variables: { d: DEVICE, ids: ['eeeeeeee-eeee-4eee-8eee-0000000000e1'] },
    });
    expect(ack.body.data).toEqual({ ackChatEnvelopes: 1 });
  });
});

describe('the chat socket', () => {
  const socketUrl = () => gateway.url.replace('http', 'ws').replace('/graphql', CHAT_SOCKET_PATH);

  /** Opens a raw upgrade and reports the HTTP status, or 101 when it was accepted. */
  const upgrade = (headers: Record<string, string>): Promise<number> =>
    new Promise((resolve) => {
      const ws = new WebSocket(socketUrl(), 'graphql-transport-ws', { headers });
      ws.on('open', () => {
        ws.close();
        resolve(101);
      });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
      });
      ws.on('error', () => undefined);
    });

  const subscribe = (cookie: string) => {
    const received: unknown[] = [];
    const client = createClient({
      url: socketUrl(),
      webSocketImpl: class extends WebSocket {
        constructor(url: string, protocols: string[]) {
          super(url, protocols, { headers: { cookie, origin: ORIGIN } });
        }
      },
      retryAttempts: 0,
      lazy: false,
    });
    const done = new Promise<void>((resolve, reject) => {
      client.subscribe(
        { query: 'subscription { chatWaiting }' },
        {
          next: (value) => received.push(value),
          error: (err) => {
            reject(err instanceof Error ? err : new Error('socket closed'));
          },
          complete: resolve,
        },
      );
    });
    return { client, received, done };
  };

  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

  it('refuses a missing or foreign Origin, no session, and unverified members', async () => {
    const me = member();
    const cookie = await cookieOf(me);
    expect(await upgrade({ cookie })).toBe(403);
    expect(await upgrade({ cookie, origin: 'https://evil.example' })).toBe(403);
    expect(await upgrade({ origin: ORIGIN })).toBe(401);
    expect(await upgrade({ cookie: await cookieOf(member(false)), origin: ORIGIN })).toBe(403);
    expect(await upgrade({ cookie, origin: ORIGIN })).toBe(101);
  });

  it('sends chatWaiting, and only for the member nudged, coalescing bursts', async () => {
    const [me, other] = [member(), member()];
    const mine = subscribe(await cookieOf(me));
    const theirs = subscribe(await cookieOf(other));
    await settle();
    nudges.deliver(JSON.stringify({ accountId: me }));
    nudges.deliver(JSON.stringify({ accountId: me }));
    nudges.deliver(JSON.stringify({ accountId: me }));
    await settle();
    expect(mine.received).toEqual([{ data: { chatWaiting: true } }]);
    expect(theirs.received).toEqual([]);

    // A nudge carrying anything more is not passed on.
    nudges.deliver(JSON.stringify({ accountId: other, senderId: me }));
    await settle();
    expect(theirs.received).toEqual([]);
    await mine.client.dispose();
    await theirs.client.dispose();
  });

  it('closes when the member is no longer allowed to chat', async () => {
    const me = member();
    const sub = subscribe(await cookieOf(me));
    await settle();
    identity.verified.delete(me);
    // The gateway caches account state for 15 s (ACCOUNT_STATE_TTL_MS); wait it out.
    await new Promise((resolve) => setTimeout(resolve, 15_100));
    nudges.deliver(JSON.stringify({ accountId: me }));
    await expect(sub.done).rejects.toBeDefined();
    expect(sub.received).toEqual([]);
  }, 20_000);

  it('runs only `subscription { chatWaiting }`', async () => {
    const me = member();
    const cookie = await cookieOf(me);
    const query = (q: string) =>
      new Promise<unknown>((resolve) => {
        const c = createClient({
          url: socketUrl(),
          webSocketImpl: class extends WebSocket {
            constructor(url: string, protocols: string[]) {
              super(url, protocols, { headers: { cookie, origin: ORIGIN } });
            }
          },
          retryAttempts: 0,
        });
        c.subscribe(
          { query: q },
          {
            next: () => undefined,
            error: (err) => {
              resolve(err);
              void c.dispose();
            },
            complete: () => {
              resolve('complete');
              void c.dispose();
            },
          },
        );
      });
    // Valid GraphQL, but not the chat nudge: refused before anything runs.
    expect(await query('query { matches { edges { cursor } } }')).toBeInstanceOf(Array);
    expect(
      await query('subscription A { chatWaiting } query B { matches { edges { cursor } } }'),
    ).toBeInstanceOf(Array);
    expect(messaging.calls).toEqual([]);
    expect(matching.calls).toEqual([]);
  });
});

describe('chat attachments (ADR-0032)', () => {
  const UPLOAD = `mutation($m: ID!, $k: ChatAttachmentKind!, $n: Int!) { createChatAttachmentUpload(matchId: $m, kind: $k, byteLength: $n) { attachmentId uploadUrl expiresAt } }`;
  const LINK = `query($a: ID!) { chatAttachmentLink(attachmentId: $a) { url expiresAt } }`;
  const FILE = 'ffffffff-ffff-4fff-8fff-0000000000a1';

  it('reserves an upload for the other member of the match, without caching', async () => {
    const [me, them] = [member(), member()];
    matching.handlers.set('getMatch', () => ({
      match: { matchId: MATCH, otherAccountId: them, createdAt: AT, cursor: '' },
    }));
    messaging.handlers.set('createAttachmentUpload', () => ({
      attachmentId: FILE,
      uploadUrl: 'https://storage.test/put',
      expiresAt: AT,
    }));
    const response = await gql(gateway.url, UPLOAD, {
      ...(await as(me)),
      variables: { m: MATCH, k: 'VOICE', n: 2048 },
    });
    expect(response.body.data).toEqual({
      createChatAttachmentUpload: {
        attachmentId: FILE,
        uploadUrl: 'https://storage.test/put',
        expiresAt: AT.toISOString(),
      },
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(calls('createAttachmentUpload')[0]?.request).toMatchObject({
      accountId: me,
      otherAccountId: them,
      kind: 2,
      byteLength: '2048',
    });
  });

  it('refuses oversized files before calling anyone, and needs the selfie check', async () => {
    const response = await gql(gateway.url, UPLOAD, {
      ...(await as(member())),
      variables: { m: MATCH, k: 'PHOTO', n: 11 * 1024 * 1024 },
    });
    expect(codes(response)).toEqual(['BAD_USER_INPUT']);
    const unverified = await gql(gateway.url, LINK, {
      ...(await as(member(false))),
      variables: { a: FILE },
    });
    expect(codes(unverified)).toEqual(['VERIFICATION_REQUIRED']);
    expect(messaging.calls).toEqual([]);
  });

  it('passes on a download link, or the one NOT_FOUND', async () => {
    const me = member();
    messaging.handlers.set('getAttachmentLink', () => ({
      downloadUrl: 'https://storage.test/get',
      expiresAt: AT,
    }));
    const ok = await gql(gateway.url, LINK, { ...(await as(me)), variables: { a: FILE } });
    expect(ok.body.data).toEqual({
      chatAttachmentLink: { url: 'https://storage.test/get', expiresAt: AT.toISOString() },
    });
    messaging.handlers.set('getAttachmentLink', () => {
      throw new GrpcFailure(status.NOT_FOUND, 'That chat is not available.');
    });
    expect(
      codes(await gql(gateway.url, LINK, { ...(await as(me)), variables: { a: FILE } })),
    ).toEqual(['NOT_FOUND']);
  });
});
