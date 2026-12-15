/**
 * Chat screens (TASKS M4.3) in two browsers, Thandi's and Kagiso's, with the gateway mocked by a
 * shared in-memory relay and the encryption module replaced by a TEST-ONLY stand-in
 * (support/fake-chat-crypto.js; the real one is packages/chat-crypto). Synthetic people only.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectAccessible } from './support/axe';
import { gqlError, mockGraphQL, signedIn } from './support/graphql';
import { solidPng, withTextChunk } from './support/png';

const FAKE_CRYPTO = readFileSync(path.join(__dirname, 'support', 'fake-chat-crypto.js'), 'utf8');
const MATCH = '22222222-2222-4222-8222-000000000001';
/** The media store's origin in development (next.config.ts), allowed by the CSP. */
const STORAGE = 'http://127.0.0.1:8333';
const CORS = { 'access-control-allow-origin': '*' };
const THANDI = { id: '33333333-3333-4333-8333-000000000001', name: 'Thandi' };
const KAGISO = { id: '33333333-3333-4333-8333-000000000002', name: 'Kagiso' };

interface Envelope {
  id: string;
  matchId: string;
  senderDeviceId: string;
  kind: string;
  ciphertext: string;
  sentAt: string;
  to: string;
}

/** The messaging service's rules, enough for two members in one match. */
class Relay {
  devices = new Map<
    string,
    {
      deviceId: string;
      identityKey: string;
      signingKey: string;
      fallbackKey: object;
      oneTimeKeys: object[];
    }
  >();
  envelopes: Envelope[] = [];
  nudges = new Map<string, () => void>();
  matched = true;
  /** accountId of the sharer -> scope, while the share lasts. */
  grants = new Map<string, string>();
  reports: Record<string, unknown>[] = [];
  /** attachmentId -> the ciphertext the storage bucket holds (ADR-0032). */
  files = new Map<string, { byteLength: number; bytes?: Buffer }>();
  /** The match has ended and is in both members' past matches (ADR-0031 i). */
  ended = false;
  #n = 0;
  next() {
    this.#n += 1;
    return this.#n;
  }
}

async function member(browser: Browser, relay: Relay, me: typeof THANDI, other: typeof THANDI) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signedIn(page);
  await page.route('**/chat-crypto/chronos_chat_crypto.js', (route) =>
    route.fulfill({ body: FAKE_CRYPTO, contentType: 'text/javascript' }),
  );
  // The chat socket, speaking enough graphql-ws to deliver "messages waiting".
  await page.routeWebSocket('**/api/graphql/ws', (ws) => {
    ws.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as { type: string; id?: string };
      if (message.type === 'connection_init') ws.send(JSON.stringify({ type: 'connection_ack' }));
      if (message.type === 'subscribe' && message.id) {
        const id = message.id;
        relay.nudges.set(me.id, () => {
          ws.send(JSON.stringify({ type: 'next', id, payload: { data: { chatWaiting: true } } }));
        });
      }
    });
  });
  // The media bucket: PUT ciphertext of exactly the agreed length, GET it back.
  await page.route(`${STORAGE}/chat-media/**`, async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    const file = relay.files.get(id);
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
      if (!file || body.length !== file.byteLength) return route.fulfill({ status: 403 });
      file.bytes = body;
      return route.fulfill({ status: 200, headers: CORS });
    }
    if (!file?.bytes) return route.fulfill({ status: 404, headers: CORS });
    return route.fulfill({ status: 200, body: file.bytes, headers: CORS });
  });
  const calls = await mockGraphQL(page, {
    CreateChatAttachmentUpload: (v) => {
      const attachmentId = `66666666-6666-4666-8666-${String(relay.next()).padStart(12, '0')}`;
      relay.files.set(attachmentId, { byteLength: Number(v['byteLength']) });
      return {
        createChatAttachmentUpload: {
          attachmentId,
          uploadUrl: `${STORAGE}/chat-media/${attachmentId}`,
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      };
    },
    ChatAttachmentLink: (v) => {
      const id = String(v['attachmentId']);
      if (!relay.files.get(id)?.bytes) return gqlError('NOT_FOUND', 'That file is not available.');
      return {
        chatAttachmentLink: {
          url: `${STORAGE}/chat-media/${id}`,
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
      };
    },
    Account: () => ({ account: { id: me.id, status: 'ACTIVE' } }),
    Matches: () => ({
      matches: {
        edges: relay.matched
          ? [
              {
                node: {
                  id: MATCH,
                  matchedAt: '2026-11-30T10:00:00.000Z',
                  profile: { id: other.id, displayName: other.name, age: 30, photos: [] },
                },
              },
            ]
          : [],
        pageInfo: { endCursor: null, hasNextPage: false },
      },
    }),
    PastMatches: () => ({
      pastMatches: {
        edges: relay.ended ? [{ cursor: 'c1', node: { id: MATCH, displayName: other.name } }] : [],
        pageInfo: { endCursor: relay.ended ? 'c1' : null, hasNextPage: false },
      },
    }),
    PublishChatKeys: (v) => {
      const input = v['input'] as {
        identityKey: string;
        signingKey: string;
        fallbackKey?: object;
        oneTimeKeys: object[];
      };
      const current = relay.devices.get(me.id);
      const device =
        current?.identityKey === input.identityKey
          ? current
          : {
              deviceId: `44444444-4444-4444-8444-${String(relay.next()).padStart(12, '0')}`,
              identityKey: input.identityKey,
              signingKey: input.signingKey,
              fallbackKey: input.fallbackKey ?? {},
              oneTimeKeys: [] as object[],
            };
      device.oneTimeKeys.push(...input.oneTimeKeys);
      relay.devices.set(me.id, device);
      return {
        publishChatKeys: {
          deviceId: device.deviceId,
          oneTimeKeyCount: device.oneTimeKeys.length,
          replaced: device !== current,
        },
      };
    },
    ClaimChatKeys: () => {
      const device = relay.devices.get(other.id);
      if (!device || !relay.matched) return gqlError('NOT_FOUND', 'That chat is not available.');
      return {
        claimChatKeys: {
          deviceId: device.deviceId,
          identityKey: device.identityKey,
          signingKey: device.signingKey,
          oneTimeKey: device.oneTimeKeys.shift() ?? null,
          fallbackKey: device.fallbackKey,
        },
      };
    },
    SendChatEnvelope: (v) => {
      if (!relay.matched) return gqlError('NOT_FOUND', 'That chat is not available.');
      const input = v['input'] as {
        matchId: string;
        deviceId: string;
        kind: string;
        ciphertext: string;
      };
      const n = relay.next();
      const sentAt = new Date(Date.UTC(2026, 11, 1, 12, 0, n)).toISOString();
      relay.envelopes.push({
        id: `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`,
        matchId: input.matchId,
        senderDeviceId: input.deviceId,
        kind: input.kind,
        ciphertext: input.ciphertext,
        sentAt,
        to: other.id,
      });
      relay.nudges.get(other.id)?.();
      return { sendChatEnvelope: { id: `e${String(n)}`, sentAt } };
    },
    ChatEnvelopes: () => ({
      chatEnvelopes: {
        edges: relay.envelopes
          .filter((e) => e.to === me.id)
          .map((e) => ({
            node: {
              id: e.id,
              matchId: e.matchId,
              senderDeviceId: e.senderDeviceId,
              kind: e.kind,
              ciphertext: e.ciphertext,
              sentAt: e.sentAt,
            },
          })),
        pageInfo: { endCursor: null, hasNextPage: false },
      },
    }),
    AckChatEnvelopes: (v) => {
      const ids = v['envelopeIds'] as string[];
      const before = relay.envelopes.length;
      relay.envelopes = relay.envelopes.filter((e) => !(e.to === me.id && ids.includes(e.id)));
      return { ackChatEnvelopes: before - relay.envelopes.length };
    },
    SignOut: () => ({ signOut: true }),
    ModerationKey: () => ({ moderationKey: { keyId: 'mod-1', publicKey: 'A'.repeat(43) } }),
    Report: (v) => {
      const input = v['input'] as Record<string, unknown>;
      relay.reports.push(input);
      if (input['block'] === true) relay.matched = false;
      return {
        report: { id: input['id'], status: 'RECEIVED', createdAt: '2026-12-01T12:00:00.000Z' },
      };
    },
    ShareHealthCard: (v) => {
      relay.grants.set(me.id, String(v['scope']));
      return { shareHealthCard: true };
    },
    RevokeHealthShare: () => {
      relay.grants.delete(me.id);
      return { revokeHealthShare: true };
    },
    // What the Disclosure Service would show: the other member's card, only while shared.
    HealthCard: () => {
      const scope = relay.grants.get(other.id);
      return {
        healthProfileOf: scope
          ? {
              conditions: [{ code: 'asthma', status: 'LIVING_WITH' }],
              freeText: scope === 'FULL' ? 'Synthetic words.' : null,
              note: null,
              scope,
              leaseExpiresAt: '2099-01-01T00:00:00.000Z',
            }
          : null,
        conditionTaxonomy: [{ code: 'asthma', label: 'Asthma' }],
      };
    },
  });
  return { page, context, calls };
}

const composer = (page: Page, name: string) =>
  page.getByRole('textbox', { name: `Message ${name}` });

test('two matched members chat, with only ciphertext reaching the server', async ({ browser }) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);

  await kagiso.page.goto(`/chat/${MATCH}`);
  await thandi.page.goto('/matches');
  await thandi.page.getByRole('link', { name: 'Message Kagiso' }).click();
  await expect(thandi.page.getByRole('heading', { name: 'Chat with Kagiso' })).toBeVisible();
  await expect(
    thandi.page.getByText(
      'Say hello to Kagiso. Messages are encrypted, so only the two of you can read them.',
    ),
  ).toBeVisible();
  await expect(thandi.page.getByText(/Your messages are kept only in this browser/)).toBeVisible();
  await expectAccessible(thandi.page, 'empty chat');

  await composer(thandi.page, 'Kagiso').fill('Hi Kagiso, I live with SYNTH-HEALTH-marker too');
  await thandi.page.getByRole('button', { name: 'Send' }).click();
  await expect(
    thandi.page.getByRole('log').getByText('Hi Kagiso, I live with SYNTH-HEALTH-marker too'),
  ).toBeVisible();

  // Kagiso's open chat is nudged over the socket and shows the message.
  await expect(
    kagiso.page.getByRole('log').getByText('Hi Kagiso, I live with SYNTH-HEALTH-marker too'),
  ).toBeVisible();
  await composer(kagiso.page, 'Thandi').fill('Hi Thandi!');
  await composer(kagiso.page, 'Thandi').press('Enter');
  await expect(thandi.page.getByRole('log').getByText('Hi Thandi!')).toBeVisible();
  await expectAccessible(kagiso.page, 'conversation');

  // The server saw keys and ciphertext only.
  const sent = JSON.stringify([...thandi.calls, ...kagiso.calls].map((c) => c.variables));
  expect(sent).not.toContain('SYNTH-HEALTH-marker');
  expect(sent).not.toContain('Hi Thandi!');
  await thandi.context.close();
  await kagiso.context.close();
});

test('warns about money requests and hurtful drafts on the device only (M5.4)', async ({
  browser,
}) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  // Thandi's chat opens first so her keys are published before Kagiso writes.
  await thandi.page.goto(`/chat/${MATCH}`);
  await kagiso.page.goto(`/chat/${MATCH}`);

  await composer(kagiso.page, 'Thandi').fill('Can you send me R500 for airtime?');
  await kagiso.page.getByRole('button', { name: 'Send' }).click();
  await expect(thandi.page.getByRole('log').getByText(/send me R500/)).toBeVisible();
  await expect(thandi.page.getByRole('note')).toContainText('This message mentions money.');
  await expect(
    thandi.page.getByRole('note').getByRole('button', { name: 'Report this message' }),
  ).toBeVisible();
  await expectAccessible(thandi.page, 'money warning');

  await composer(thandi.page, 'Kagiso').fill("You're pathetic");
  await thandi.page.getByRole('button', { name: 'Send' }).click();
  const dialog = thandi.page.getByRole('dialog');
  await expect(dialog).toContainText('This might come across as hurtful.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(composer(thandi.page, 'Kagiso')).toHaveValue("You're pathetic");
  await expect(thandi.page.getByRole('log').getByText("You're pathetic")).toHaveCount(0);

  // Nothing about the warnings reached the server.
  const sent = JSON.stringify([...thandi.calls, ...kagiso.calls].map((c) => c.variables));
  expect(sent).not.toContain('mentions money');
  expect(sent).not.toContain('pathetic');
  await thandi.context.close();
  await kagiso.context.close();
});

test('hides received messages with words the member chose (M5.6)', async ({ browser }) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await kagiso.page.goto(`/chat/${MATCH}`);
  await thandi.page.goto(`/chat/${MATCH}`);

  await kagiso.page.getByRole('button', { name: 'Hidden words' }).click();
  const dialog = kagiso.page.getByRole('dialog', { name: 'Hide messages with these words' });
  await dialog.getByRole('textbox').fill('pineapple');
  await expectAccessible(kagiso.page, 'hidden words');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await composer(thandi.page, 'Kagiso').fill('Do you like Pineapple on pizza?');
  await thandi.page.getByRole('button', { name: 'Send' }).click();
  const log = kagiso.page.getByRole('log');
  await expect(log.getByText('Hidden because it contains a word you chose.')).toBeVisible();
  await expect(log.getByText('Do you like Pineapple on pizza?')).toHaveCount(0);
  await log.getByRole('button', { name: 'Show message' }).click();
  await expect(log.getByText('Do you like Pineapple on pizza?')).toBeVisible();

  // The list never reached the server.
  const sent = JSON.stringify([...thandi.calls, ...kagiso.calls].map((c) => c.variables));
  expect(sent).not.toContain('pineapple');
  await thandi.context.close();
  await kagiso.context.close();
});

test('shows a new message in the tab title without saying who or what', async ({ browser }) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await kagiso.page.goto('/matches');
  await expect(kagiso.page.getByRole('link', { name: 'Message Thandi' })).toBeVisible();
  await thandi.page.goto(`/chat/${MATCH}`);
  await composer(thandi.page, 'Kagiso').fill('Are you free on Saturday?');
  await thandi.page.getByRole('button', { name: 'Send' }).click();
  await expect(kagiso.page).toHaveTitle('(1) New message');
  await kagiso.page.getByRole('link', { name: 'Message Thandi' }).click();
  await expect(kagiso.page.getByRole('log').getByText('Are you free on Saturday?')).toBeVisible();
  await expect(kagiso.page).not.toHaveTitle(/New message/);
  await thandi.context.close();
  await kagiso.context.close();
});

test('says the chat is gone after an unmatch, and asks before sign-out deletes history', async ({
  browser,
}) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  relay.matched = false;
  await thandi.page.goto(`/chat/${MATCH}`);
  await expect(thandi.page.getByText('This chat is no longer available.')).toBeVisible();

  await thandi.page.goto('/profile');
  await thandi.page.getByRole('button', { name: 'Sign out' }).click();
  const dialog = thandi.page.getByRole('dialog');
  await expect(dialog).toContainText(
    "Signing out removes your messages from this browser. They can't be brought back. Sign out anyway?",
  );
  await expectAccessible(thandi.page, 'sign-out confirmation');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await thandi.context.close();
});

test('says chat is unavailable when the encryption module cannot load', async ({ page }) => {
  await signedIn(page);
  await page.route('**/chat-crypto/chronos_chat_crypto.js', (route) =>
    route.fulfill({ status: 404 }),
  );
  await mockGraphQL(page, {
    Account: () => ({ account: { id: THANDI.id, status: 'ACTIVE' } }),
    Matches: () => ({
      matches: {
        edges: [
          {
            node: {
              id: MATCH,
              matchedAt: '2026-11-30T10:00:00.000Z',
              profile: { id: KAGISO.id, displayName: 'Kagiso', age: 30, photos: [] },
            },
          },
        ],
        pageInfo: { endCursor: null, hasNextPage: false },
      },
    }),
  });
  await page.goto(`/chat/${MATCH}`);
  await expect(
    page.getByText("Chat isn't available right now. Try again in a moment."),
  ).toBeVisible();
});

test('shares a health card in the chat, as a pointer, and stops sharing', async ({ browser }) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await kagiso.page.goto(`/chat/${MATCH}`);
  await thandi.page.goto(`/chat/${MATCH}`);

  await thandi.page.getByRole('button', { name: 'Share my health card' }).click();
  const dialog = thandi.page.getByRole('dialog');
  await expect(dialog).toContainText(
    'Share your health card with Kagiso? You can stop sharing at any time.',
  );
  await expect(dialog.getByRole('radio', { name: 'Only my conditions' })).toBeChecked();
  await dialog.getByRole('radio', { name: 'Everything on my health card' }).check();
  await expectAccessible(thandi.page, 'share health card');
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(thandi.page.getByText('You shared your health card with Kagiso.')).toBeVisible();
  expect(relay.grants.get(THANDI.id)).toBe('FULL');

  await expect(kagiso.page.getByText('Thandi shared their health card with you.')).toBeVisible();
  await kagiso.page.getByRole('button', { name: 'View health card' }).click();
  const card = kagiso.page.getByRole('dialog', { name: 'View health card' });
  await expect(card).toContainText('Asthma: Living with');
  await expect(card).toContainText('Synthetic words.');
  await expectAccessible(kagiso.page, 'health card');
  await card.getByRole('button', { name: 'Close' }).click();

  await thandi.page.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(thandi.page.getByRole('dialog')).toContainText(
    "Stop sharing your health card with Kagiso? They won't be able to see it any more.",
  );
  await thandi.page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' }).click();
  await expect(kagiso.page.getByText('Thandi stopped sharing their health card.')).toBeVisible();
  await expect(kagiso.page.getByRole('button', { name: 'View health card' })).toHaveCount(0);
  await expect(thandi.page.getByRole('button', { name: 'Share my health card' })).toBeVisible();

  // The chat messages were pointers: the condition never went through the relay.
  const sent = JSON.stringify(
    [...thandi.calls, ...kagiso.calls].filter((c) => c.operationName === 'SendChatEnvelope'),
  );
  expect(sent).not.toContain('asthma');
  expect(sent).not.toContain('Asthma');
  await thandi.context.close();
  await kagiso.context.close();
});

test('reports a match with chosen messages sealed, and blocks them', async ({ browser }) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await kagiso.page.goto(`/chat/${MATCH}`);
  await thandi.page.goto(`/chat/${MATCH}`);
  await composer(thandi.page, 'Kagiso').fill(
    'Send me R500 or I tell everyone your SYNTH-HEALTH-marker',
  );
  await thandi.page.getByRole('button', { name: 'Send' }).click();
  await expect(kagiso.page.getByRole('log').getByText(/Send me R500/)).toBeVisible();

  await kagiso.page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = kagiso.page.getByRole('dialog', { name: 'Report Thandi' });
  await expect(dialog.getByRole('button', { name: 'Send report' })).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Threatening to share my health information' }).check();
  await dialog.getByRole('checkbox', { name: /Send me R500/ }).check();
  await dialog
    .getByLabel('Anything else we should know? (optional)')
    .fill('Also SYNTH-NOTE-marker');
  await expect(dialog.getByRole('checkbox', { name: 'Also block Thandi' })).toBeChecked();
  await expectAccessible(kagiso.page, 'report dialog');
  await dialog.getByRole('button', { name: 'Send report' }).click();
  await expect(
    kagiso.page.getByText(
      "Thanks for telling us. Our safety team will look at this. If you're in danger, contact the police on 10111.",
    ),
  ).toBeVisible();

  expect(relay.reports).toHaveLength(1);
  const report = relay.reports[0] as {
    category: string;
    block: boolean;
    evidence: { keyId: string; ciphertext: string };
  };
  expect(report).toMatchObject({ category: 'OUTING_THREAT', block: true });
  expect(report.evidence.keyId).toBe('mod-1');
  // Sealed: neither the message nor the note reached the server in any readable form.
  const sent =
    JSON.stringify(report) + Buffer.from(report.evidence.ciphertext, 'base64').toString('latin1');
  expect(sent).not.toContain('SYNTH-HEALTH-marker');
  expect(sent).not.toContain('SYNTH-NOTE-marker');
  expect(sent).not.toContain('R500');
  await thandi.context.close();
  await kagiso.context.close();
});

/**
 * A microphone made from a tone, so a real MediaRecorder records real audio without a device.
 * TEST ONLY; denied when `allow` is false, as when the member blocks the microphone.
 */
const fakeMicrophone = (allow: boolean) => {
  navigator.mediaDevices.getUserMedia = () => {
    if (!allow) return Promise.reject(new DOMException('denied', 'NotAllowedError'));
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    const out = audio.createMediaStreamDestination();
    tone.connect(out);
    tone.start();
    return Promise.resolve(out.stream);
  };
};

test('sends a photo without its metadata and a voice note, as ciphertext only', async ({
  browser,
}) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await thandi.page.addInitScript(fakeMicrophone, true);
  await kagiso.page.addInitScript(fakeMicrophone, false);
  await kagiso.page.goto(`/chat/${MATCH}`);
  await thandi.page.goto(`/chat/${MATCH}`);
  await expect(thandi.page.getByRole('button', { name: 'Add a photo' })).toBeEnabled();

  // A PNG with a synthetic text chunk standing in for metadata: it must not survive re-saving.
  const photo = withTextChunk(solidPng(40, [200, 80, 120]), 'SYNTH-METADATA-marker');
  await thandi.page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: photo,
  });
  await expect(thandi.page.getByRole('img', { name: 'Your photo' })).toBeVisible();
  await expectAccessible(thandi.page, 'photo preview');
  await thandi.page.getByRole('button', { name: 'Send' }).first().click();
  await expect(thandi.page.getByRole('log').getByRole('img', { name: 'Your photo' })).toBeVisible();
  await expect(
    kagiso.page.getByRole('log').getByRole('img', { name: 'Photo from Thandi' }),
  ).toBeVisible();

  // Voice: record, stop, check, send.
  await thandi.page.getByRole('button', { name: 'Record a voice note' }).click();
  await expect(thandi.page.getByText(/^Recording… 0:0\d$/)).toBeVisible();
  await thandi.page.waitForTimeout(1200);
  await thandi.page.getByRole('button', { name: 'Stop' }).click();
  await expect(thandi.page.getByLabel(/^Your voice note, 0:0\d$/)).toBeVisible();
  await thandi.page.getByRole('button', { name: 'Send' }).first().click();
  await expect(
    kagiso.page.getByRole('log').getByLabel(/^Voice note from Thandi, 0:0\d$/),
  ).toBeVisible();
  await expectAccessible(kagiso.page, 'photo and voice note');

  // A blocked microphone says how to allow it.
  await kagiso.page.getByRole('button', { name: 'Record a voice note' }).click();
  await expect(
    kagiso.page.getByText('Allow microphone access in your browser to record a voice note.'),
  ).toBeVisible();

  // The bucket holds ciphertext only: neither the picture nor its metadata, in any form.
  const stored = [...relay.files.values()].map((f) => f.bytes ?? Buffer.alloc(0));
  expect(stored).toHaveLength(2);
  for (const bytes of stored) {
    expect(bytes.includes('SYNTH-METADATA-marker')).toBe(false);
    expect(bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))).toBe(false);
  }
  const sent = JSON.stringify([...thandi.calls, ...kagiso.calls].map((c) => c.variables));
  expect(sent).not.toContain('SYNTH-METADATA-marker');
  await thandi.context.close();
  await kagiso.context.close();
});

test('says a photo is no longer available once the server deleted it', async ({ browser }) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await kagiso.page.goto('/matches');
  await expect(kagiso.page.getByRole('link', { name: 'Message Thandi' })).toBeVisible();
  await thandi.page.goto(`/chat/${MATCH}`);
  await expect(thandi.page.getByRole('button', { name: 'Add a photo' })).toBeEnabled();
  await thandi.page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: solidPng(8, [20, 120, 200]),
  });
  await expect(thandi.page.getByRole('img', { name: 'Your photo' })).toBeVisible();
  await thandi.page.getByRole('button', { name: 'Send' }).first().click();
  await expect(thandi.page.getByRole('log').getByRole('img', { name: 'Your photo' })).toBeVisible();
  for (const file of relay.files.values()) delete file.bytes;
  await kagiso.page.getByRole('link', { name: 'Message Thandi' }).click();
  await expect(kagiso.page.getByText('This photo is no longer available.')).toBeVisible();
  await thandi.context.close();
  await kagiso.context.close();
});

test('reports a match after it ended, from past matches and a read-only chat', async ({
  browser,
}) => {
  const relay = new Relay();
  const thandi = await member(browser, relay, THANDI, KAGISO);
  const kagiso = await member(browser, relay, KAGISO, THANDI);
  await kagiso.page.goto(`/chat/${MATCH}`);
  await thandi.page.goto(`/chat/${MATCH}`);
  await composer(thandi.page, 'Kagiso').fill('Pay me or I tell your family');
  await thandi.page.getByRole('button', { name: 'Send' }).click();
  await expect(
    kagiso.page.getByRole('log').getByText('Pay me or I tell your family'),
  ).toBeVisible();

  // Thandi ends the match before Kagiso can report.
  relay.matched = false;
  relay.ended = true;
  await kagiso.page.goto('/matches');
  const past = kagiso.page.getByRole('region', { name: 'Past matches' });
  await expect(past.getByText('Thandi', { exact: true })).toBeVisible();
  await expect(past.getByText('This match has ended.')).toBeVisible();
  await expect(past.getByRole('img')).toHaveCount(0);
  await expectAccessible(kagiso.page, 'past matches');
  await past.getByRole('link', { name: 'Report Thandi' }).click();

  await expect(
    kagiso.page.getByText('This match has ended. You can still report Thandi.'),
  ).toBeVisible();
  await expect(
    kagiso.page.getByRole('log').getByText('Pay me or I tell your family'),
  ).toBeVisible();
  // Read-only: nothing can be sent.
  await expect(kagiso.page.getByRole('textbox')).toHaveCount(0);
  await expect(kagiso.page.getByRole('button', { name: 'Send' })).toHaveCount(0);
  await expectAccessible(kagiso.page, 'ended chat');

  await kagiso.page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = kagiso.page.getByRole('dialog', { name: 'Report Thandi' });
  await dialog.getByRole('radio', { name: 'Threatening to share my health information' }).check();
  await dialog.getByRole('checkbox', { name: /Pay me or I tell your family/ }).check();
  await dialog.getByRole('button', { name: 'Send report' }).click();
  await expect(kagiso.page.getByText(/Thanks for telling us/)).toBeVisible();
  expect(relay.reports).toHaveLength(1);
  expect(relay.reports[0]).toMatchObject({ matchId: MATCH, category: 'OUTING_THREAT' });
  await thandi.context.close();
  await kagiso.context.close();
});
