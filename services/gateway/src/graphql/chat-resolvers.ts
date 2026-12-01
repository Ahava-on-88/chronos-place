import { ATTACHMENT_LIMITS, CHAT_LIMITS } from '@chronos/contracts/chat';
import { AttachmentKind, EnvelopeKind } from '@chronos/contracts/messaging';
import { status } from '@grpc/grpc-js';
import { GraphQLError } from 'graphql';
import { z } from 'zod';
import type { GatewayContext } from '../auth/context.js';
import { fromGrpc } from '../identity/errors.js';
import { toDate, type WireTimestamp } from '../identity/identity-client.js';
import type { RateLimiter } from '../limits/rate-limit.js';
import type { MatchingClient } from '../matching/matching-client.js';
import type { MessagingClient } from '../messaging/messaging-client.js';
import type { ResolverMap } from './not-available.js';

const SIGN_IN = () =>
  new GraphQLError('Sign in to continue.', { extensions: { code: 'UNAUTHENTICATED' } });
const INVALID = () =>
  new GraphQLError('Invalid input.', { extensions: { code: 'BAD_USER_INPUT' } });
// One answer for "no such match", "unmatched", "blocked" and "no chat device yet" (ADR-0029 d).
const NOT_AVAILABLE = () =>
  new GraphQLError('That chat is not available.', { extensions: { code: 'NOT_FOUND' } });
const DEVICE_CHANGED = () =>
  new GraphQLError('That device is no longer current.', {
    extensions: { code: 'CHAT_DEVICE_CHANGED' },
  });

/** vodozemac's unpadded base64 (ADR-0028): keys 43 characters, signatures 86. */
const b64 = (length: number) => z.string().regex(new RegExp(`^[A-Za-z0-9+/]{${String(length)}}$`));
const signedKey = z.object({
  keyId: z.string().regex(/^[A-Za-z0-9+/]{1,64}$/),
  publicKey: b64(43),
  signature: b64(86),
});
/** Standard base64 with padding, at most the ciphertext limit once decoded. */
const MAX_B64 = Math.ceil(CHAT_LIMITS.maxCiphertextBytes / 3) * 4;
const ciphertext = z
  .string()
  .min(4)
  .max(MAX_B64)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);

const KINDS = {
  PRE_KEY: EnvelopeKind.ENVELOPE_KIND_PRE_KEY,
  MESSAGE: EnvelopeKind.ENVELOPE_KIND_MESSAGE,
};
const KIND_NAMES = new Map<number, keyof typeof KINDS>([
  [EnvelopeKind.ENVELOPE_KIND_PRE_KEY, 'PRE_KEY'],
  [EnvelopeKind.ENVELOPE_KIND_MESSAGE, 'MESSAGE'],
]);

const inputs = {
  publish: z.object({
    input: z.object({
      identityKey: b64(43),
      signingKey: b64(43),
      fallbackKey: signedKey.nullish(),
      oneTimeKeys: z.array(signedKey).max(CHAT_LIMITS.maxOneTimeKeys).default([]),
    }),
  }),
  match: z.object({ matchId: z.uuid() }),
  send: z.object({
    input: z.object({
      matchId: z.uuid(),
      deviceId: z.uuid(),
      recipientDeviceId: z.uuid(),
      kind: z.enum(['PRE_KEY', 'MESSAGE']),
      ciphertext,
      clientMessageId: z.uuid(),
    }),
  }),
  list: z.object({
    deviceId: z.uuid(),
    first: z.number().int().min(1).max(CHAT_LIMITS.maxPageSize).nullish(),
    after: z.string().max(200).nullish(),
  }),
  upload: z.object({
    matchId: z.uuid(),
    kind: z.enum(['PHOTO', 'VOICE']),
    byteLength: z.number().int().min(1).max(ATTACHMENT_LIMITS.maxPhotoBytes),
  }),
  attachment: z.object({ attachmentId: z.uuid() }),
  ack: z.object({
    deviceId: z.uuid(),
    envelopeIds: z.array(z.uuid()).max(CHAT_LIMITS.maxAckIds),
  }),
};

interface WireEnvelope {
  envelopeId: string;
  matchId: string;
  senderDeviceId: string;
  kind: number;
  ciphertext: Buffer;
  sentAt: Date | WireTimestamp;
}

export interface ChatResolverDeps {
  messaging: MessagingClient;
  matching: MatchingClient;
  rateLimiter: RateLimiter;
}

/**
 * Chat keys and envelopes (M4.2, ADR-0029). Every field is behind the selfie check
 * (VERIFIED_FIELDS). The gateway passes public keys and ciphertext through and never looks inside;
 * matching resolves a match to the other member, and messaging checks the match again.
 */
export function chatResolvers(deps: ChatResolverDeps): ResolverMap {
  const call = async <T>(method: string, request: object): Promise<T> => {
    try {
      return await deps.messaging.call<T>(method, request);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === status.FAILED_PRECONDITION) throw DEVICE_CHANGED();
      throw fromGrpc(error, { notFound: NOT_AVAILABLE });
    }
  };
  /** The other member in one of the viewer's active matches, or NOT_FOUND. */
  const otherIn = async (accountId: string, matchId: string): Promise<string> => {
    try {
      const { match } = await deps.matching.call<{ match?: { otherAccountId: string } }>(
        'getMatch',
        { accountId, matchId },
      );
      if (!match?.otherAccountId) throw NOT_AVAILABLE();
      return match.otherAccountId;
    } catch (error) {
      if (error instanceof GraphQLError) throw error;
      throw fromGrpc(error, { notFound: NOT_AVAILABLE });
    }
  };
  const viewerOf = (ctx: unknown): string => {
    const { viewer } = ctx as GatewayContext;
    if (!viewer) throw SIGN_IN();
    return viewer.accountId;
  };
  const parse = <T extends z.ZodType>(schema: T, value: unknown): z.output<T> => {
    const result = schema.safeParse(value);
    if (!result.success) throw INVALID();
    return result.data;
  };
  const noStore = (ctx: unknown) => {
    (ctx as GatewayContext).noStore = true;
  };

  return {
    Query: {
      chatAttachmentLink: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        noStore(ctx);
        const { attachmentId } = parse(inputs.attachment, args);
        const link = await call<{ downloadUrl: string; expiresAt: Date | WireTimestamp }>(
          'getAttachmentLink',
          { accountId, attachmentId },
        );
        return { url: link.downloadUrl, expiresAt: toDate(link.expiresAt) };
      },

      chatEnvelopes: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        noStore(ctx);
        const { deviceId, first, after } = parse(inputs.list, args);
        const { envelopes = [], nextPageToken } = await call<{
          envelopes?: WireEnvelope[];
          nextPageToken: string;
        }>('listEnvelopes', {
          accountId,
          deviceId,
          pageSize: first ?? 50,
          pageToken: after ?? '',
        });
        return {
          edges: envelopes.map((e) => ({
            cursor: e.envelopeId,
            node: {
              id: e.envelopeId,
              matchId: e.matchId,
              senderDeviceId: e.senderDeviceId,
              kind: KIND_NAMES.get(e.kind) ?? 'MESSAGE',
              ciphertext: Buffer.from(e.ciphertext).toString('base64'),
              sentAt: toDate(e.sentAt),
            },
          })),
          pageInfo: { endCursor: nextPageToken || null, hasNextPage: nextPageToken !== '' },
        };
      },
    },
    Mutation: {
      publishChatKeys: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const { input } = parse(inputs.publish, args);
        const result = await call<{
          deviceId: string;
          oneTimeKeyCount: number;
          deviceReplaced: boolean;
        }>('publishKeys', {
          accountId,
          identityKey: input.identityKey,
          signingKey: input.signingKey,
          ...(input.fallbackKey ? { fallbackKey: input.fallbackKey } : {}),
          oneTimeKeys: input.oneTimeKeys,
        });
        return {
          deviceId: result.deviceId,
          oneTimeKeyCount: result.oneTimeKeyCount,
          replaced: result.deviceReplaced,
        };
      },

      claimChatKeys: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        noStore(ctx);
        const { matchId } = parse(inputs.match, args);
        const other = await otherIn(accountId, matchId);
        const bundle = await call<{
          deviceId: string;
          identityKey: string;
          signingKey: string;
          oneTimeKey?: { keyId: string; publicKey: string; signature: string } | null;
          fallbackKey?: { keyId: string; publicKey: string; signature: string } | null;
        }>('claimKeyBundle', { accountId, otherAccountId: other });
        if (!bundle.fallbackKey) throw NOT_AVAILABLE();
        return {
          deviceId: bundle.deviceId,
          identityKey: bundle.identityKey,
          signingKey: bundle.signingKey,
          oneTimeKey: bundle.oneTimeKey ?? null,
          fallbackKey: bundle.fallbackKey,
        };
      },

      sendChatEnvelope: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const { input } = parse(inputs.send, args);
        await deps.rateLimiter.checkChatSend(accountId);
        const bytes = Buffer.from(input.ciphertext, 'base64');
        if (bytes.length === 0 || bytes.length > CHAT_LIMITS.maxCiphertextBytes) throw INVALID();
        const recipient = await otherIn(accountId, input.matchId);
        const sent = await call<{ envelopeId: string; sentAt: Date | WireTimestamp }>(
          'sendEnvelope',
          {
            senderAccountId: accountId,
            senderDeviceId: input.deviceId,
            recipientAccountId: recipient,
            recipientDeviceId: input.recipientDeviceId,
            kind: KINDS[input.kind],
            ciphertext: bytes,
            clientMessageId: input.clientMessageId,
          },
        );
        return { id: sent.envelopeId, sentAt: toDate(sent.sentAt) };
      },

      createChatAttachmentUpload: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        noStore(ctx);
        const input = parse(inputs.upload, args);
        // An upload is a send: it counts toward the 30 a minute (ADR-0032 f).
        await deps.rateLimiter.checkChatSend(accountId);
        const other = await otherIn(accountId, input.matchId);
        const upload = await call<{
          attachmentId: string;
          uploadUrl: string;
          expiresAt: Date | WireTimestamp;
        }>('createAttachmentUpload', {
          accountId,
          otherAccountId: other,
          kind:
            input.kind === 'PHOTO'
              ? AttachmentKind.ATTACHMENT_KIND_PHOTO
              : AttachmentKind.ATTACHMENT_KIND_VOICE,
          byteLength: input.byteLength,
        });
        return {
          attachmentId: upload.attachmentId,
          uploadUrl: upload.uploadUrl,
          expiresAt: toDate(upload.expiresAt),
        };
      },

      ackChatEnvelopes: async (_parent, args, ctx) => {
        const accountId = viewerOf(ctx);
        const { deviceId, envelopeIds } = parse(inputs.ack, args);
        const { deleted } = await call<{ deleted: number }>('ackEnvelopes', {
          accountId,
          deviceId,
          envelopeIds,
        });
        return deleted;
      },
    },
  };
}
