import { CHAT_LIMITS } from '@chronos/contracts/chat';
import { AttachmentKind, EnvelopeKind as WireKind } from '@chronos/contracts/messaging';
import { DomainError } from '@chronos/service-kit';
import { Controller, Inject } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { z } from 'zod';
import type { EnvelopeKind, KeyBundle, StoredEnvelope } from './messaging/messaging-store.js';
import { Refused, type Refusal } from './messaging/messaging.service.js';
import type { MessagingRuntime } from './runtime.js';

export const MESSAGING_RUNTIME = Symbol('MESSAGING_RUNTIME');

const SERVICE = 'MessagingService';
// Fixed messages: never say whether someone blocked or unmatched you, and never echo input.
const INVALID = 'Invalid request.';
const REFUSALS: Record<Refusal, [DomainError['code'], string]> = {
  not_found: ['not_found', 'That chat is not available.'],
  device_changed: ['failed_precondition', 'That device is no longer current.'],
  unavailable: ['unavailable', 'Chat is unavailable. Try again shortly.'],
  fallback_required: ['invalid_argument', INVALID],
  pool_full: ['invalid_argument', INVALID],
  too_large: ['invalid_argument', INVALID],
};

/** vodozemac's unpadded base64 (ADR-0028). Keys are 32 bytes, signatures 64. */
const b64 = (length: number) => z.string().regex(new RegExp(`^[A-Za-z0-9+/]{${String(length)}}$`));
const publicKey = b64(43);
const signature = b64(86);
const keyId = z.string().regex(/^[A-Za-z0-9+/]{1,64}$/);
const signedKey = z.object({ keyId, publicKey, signature });

const KIND_FROM_WIRE = new Map<number, EnvelopeKind>([
  [WireKind.ENVELOPE_KIND_PRE_KEY, 'pre_key'],
  [WireKind.ENVELOPE_KIND_MESSAGE, 'message'],
]);
const KIND_TO_WIRE: Record<EnvelopeKind, number> = {
  pre_key: WireKind.ENVELOPE_KIND_PRE_KEY,
  message: WireKind.ENVELOPE_KIND_MESSAGE,
};

const schemas = {
  publish: z.object({
    accountId: z.uuid(),
    identityKey: publicKey,
    signingKey: publicKey,
    // proto-loader leaves an unset message field as null.
    fallbackKey: signedKey.nullish(),
    oneTimeKeys: z
      .array(signedKey)
      .max(CHAT_LIMITS.maxOneTimeKeys)
      .default([])
      .refine((keys) => new Set(keys.map((k) => k.keyId)).size === keys.length),
  }),
  claim: z
    .object({ accountId: z.uuid(), otherAccountId: z.uuid() })
    .refine((v) => v.accountId !== v.otherAccountId),
  send: z
    .object({
      senderAccountId: z.uuid(),
      senderDeviceId: z.uuid(),
      recipientAccountId: z.uuid(),
      recipientDeviceId: z.uuid(),
      kind: z.number().int(),
      ciphertext: z.instanceof(Buffer),
      clientMessageId: z.uuid(),
    })
    .refine((v) => v.senderAccountId !== v.recipientAccountId)
    .refine((v) => KIND_FROM_WIRE.has(v.kind))
    .refine(
      (v) => v.ciphertext.length > 0 && v.ciphertext.length <= CHAT_LIMITS.maxCiphertextBytes,
    ),
  upload: z
    .object({
      accountId: z.uuid(),
      otherAccountId: z.uuid(),
      kind: z.union([
        z.literal(AttachmentKind.ATTACHMENT_KIND_PHOTO),
        z.literal(AttachmentKind.ATTACHMENT_KIND_VOICE),
      ]),
      // uint64 arrives as a number, a string or a Long object, depending on the loader options.
      byteLength: z
        .unknown()
        .transform((v) => Number(String(v)))
        .pipe(z.number().int().min(0).max(1e9)),
    })
    .refine((v) => v.accountId !== v.otherAccountId),
  link: z.object({ accountId: z.uuid(), attachmentId: z.uuid() }),
  list: z.object({
    accountId: z.uuid(),
    deviceId: z.uuid(),
    pageSize: z.number().int().min(0).max(CHAT_LIMITS.maxPageSize).default(0),
    pageToken: z.string().max(200).default(''),
  }),
  ack: z.object({
    accountId: z.uuid(),
    deviceId: z.uuid(),
    envelopeIds: z.array(z.uuid()).max(CHAT_LIMITS.maxAckIds).default([]),
  }),
};
const DEFAULT_PAGE = 50;

function parse<T extends z.ZodType>(schema: T, request: unknown): z.output<T> {
  const result = schema.safeParse(request);
  if (!result.success) throw new DomainError('invalid_argument', INVALID);
  return result.data;
}

async function refusing<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof Refused) {
      const [code, message] = REFUSALS[err.reason];
      throw new DomainError(code, message);
    }
    throw err;
  }
}

const cursor = z.object({ t: z.iso.datetime(), id: z.uuid() });
const encode = (e: StoredEnvelope) =>
  Buffer.from(JSON.stringify({ t: e.sentAt.toISOString(), id: e.id })).toString('base64url');
function decode(token: string) {
  try {
    const c = cursor.parse(JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
    return { sentAt: new Date(c.t), id: c.id };
  } catch {
    throw new DomainError('invalid_argument', INVALID);
  }
}

const bundleToWire = (b: KeyBundle) => ({
  deviceId: b.id,
  identityKey: b.identityKey,
  signingKey: b.signingKey,
  oneTimeKey: b.oneTimeKey ?? null,
  fallbackKey: b.fallbackKey,
});

/** gRPC API of the messaging service (packages/contracts/proto/chronos/messaging/v1). */
@Controller()
export class MessagingController {
  readonly #runtime: MessagingRuntime;

  constructor(@Inject(MESSAGING_RUNTIME) runtime: MessagingRuntime) {
    this.#runtime = runtime;
  }

  @GrpcMethod(SERVICE, 'PublishKeys')
  async publishKeys(request: unknown): Promise<object> {
    const r = parse(schemas.publish, request);
    const result = await refusing(
      this.#runtime.service.publishKeys({ ...r, fallbackKey: r.fallbackKey ?? undefined }),
    );
    return {
      deviceId: result.deviceId,
      oneTimeKeyCount: result.oneTimeKeyCount,
      deviceReplaced: result.replaced,
    };
  }

  @GrpcMethod(SERVICE, 'ClaimKeyBundle')
  async claimKeyBundle(request: unknown): Promise<object> {
    const r = parse(schemas.claim, request);
    return bundleToWire(
      await refusing(this.#runtime.service.claimBundle(r.accountId, r.otherAccountId)),
    );
  }

  @GrpcMethod(SERVICE, 'SendEnvelope')
  async sendEnvelope(request: unknown): Promise<object> {
    const r = parse(schemas.send, request);
    const kind = KIND_FROM_WIRE.get(r.kind);
    if (kind === undefined) throw new DomainError('invalid_argument', INVALID);
    const sent = await refusing(this.#runtime.service.send({ ...r, kind }));
    return { envelopeId: sent.id, sentAt: sent.sentAt };
  }

  @GrpcMethod(SERVICE, 'ListEnvelopes')
  async listEnvelopes(request: unknown): Promise<object> {
    const r = parse(schemas.list, request);
    const size = r.pageSize === 0 ? DEFAULT_PAGE : r.pageSize;
    const page = await refusing(
      this.#runtime.service.list(
        r.accountId,
        r.deviceId,
        size,
        r.pageToken === '' ? undefined : decode(r.pageToken),
      ),
    );
    return {
      envelopes: page.envelopes.map((e) => ({
        envelopeId: e.id,
        matchId: e.matchId,
        senderDeviceId: e.senderDeviceId,
        kind: KIND_TO_WIRE[e.kind],
        ciphertext: e.ciphertext,
        sentAt: e.sentAt,
      })),
      nextPageToken: page.more && page.last ? encode(page.last) : '',
    };
  }

  @GrpcMethod(SERVICE, 'AckEnvelopes')
  async ackEnvelopes(request: unknown): Promise<object> {
    const r = parse(schemas.ack, request);
    return { deleted: await this.#runtime.service.ack(r.accountId, r.deviceId, r.envelopeIds) };
  }

  @GrpcMethod(SERVICE, 'CreateAttachmentUpload')
  async createAttachmentUpload(request: unknown): Promise<object> {
    const r = parse(schemas.upload, request);
    const kind = r.kind === AttachmentKind.ATTACHMENT_KIND_PHOTO ? 'photo' : 'voice';
    const upload = await refusing(
      this.#runtime.attachments.createUpload({
        accountId: r.accountId,
        otherAccountId: r.otherAccountId,
        kind,
        byteLength: r.byteLength,
      }),
    );
    return { attachmentId: upload.id, uploadUrl: upload.uploadUrl, expiresAt: upload.expiresAt };
  }

  @GrpcMethod(SERVICE, 'GetAttachmentLink')
  async getAttachmentLink(request: unknown): Promise<object> {
    const r = parse(schemas.link, request);
    const link = await refusing(this.#runtime.attachments.link(r.accountId, r.attachmentId));
    return { downloadUrl: link.url, expiresAt: link.expiresAt };
  }
}
