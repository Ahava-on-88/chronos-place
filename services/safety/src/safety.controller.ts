import type { Logger } from '@chronos/logger';
import { DomainError, SERVICE_LOGGER } from '@chronos/service-kit';
import { Controller, Inject } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { z } from 'zod';
import {
  type CheckIn,
  CheckInAlreadyOpen,
  CHECK_IN_MAX_MS,
  CHECK_IN_MIN_MS,
  NoConfirmedContact,
} from './check-in-store.js';
import { type Contact, TooManyInvitations } from './contact-store.js';
import { emailHint } from './contact-hint.js';
import { allClearEmail, invitationEmail, plansEmail } from './email/messages.js';
import { SAFETY_RUNTIME, type SafetyRuntime } from './runtime.js';

/** A name the member typed: one line, no angle brackets, 1 to 60 characters. */
const name = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^<>\r\n]+$/);
const account = z.object({ accountId: z.uuid() });
const setContact = account.extend({
  contactName: name,
  contactEmail: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  memberName: name,
});
/** A protobuf int64 as the loader hands it over: a Long ({low, high}), a string or a number. */
const int64 = z.union([
  z.number().int(),
  z
    .string()
    .regex(/^-?\d{1,12}$/)
    .transform(Number),
  z
    .object({ low: z.number().int(), high: z.number().int() })
    .transform(({ low, high }) => high * 2 ** 32 + (low >>> 0)),
]);
/**
 * google.protobuf.Timestamp as it arrives: a Date where the contracts' Timestamp wrapper is loaded
 * (as in the gateway), otherwise seconds and nanos. A missing field means the epoch, refused later.
 */
const timestamp = z.union([
  z.date(),
  z
    .object({
      seconds: int64.optional(),
      nanos: z.number().int().min(0).max(999_999_999).optional(),
    })
    .transform(
      ({ seconds, nanos }) =>
        new Date((seconds ?? 0) * 1000 + Math.floor((nanos ?? 0) / 1_000_000)),
    ),
]);

const startCheckIn = account.extend({
  dueAt: timestamp,
  details: z
    .string()
    .trim()
    .max(500)
    // eslint-disable-next-line no-control-regex -- control characters other than new lines
    .regex(/^[^\u0000-\u0009\u000b-\u001f\u007f]*$/)
    .optional()
    .default(''),
  shareNow: z.boolean().optional().default(false),
});
const confirm = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

const invalid = () => new DomainError('invalid_argument', 'Invalid request.');

const toProto = (contact: Contact) => ({
  name: contact.name,
  emailHint: emailHint(contact.email),
  ...(contact.confirmedAt ? { confirmedAt: contact.confirmedAt } : {}),
});

const checkInToProto = (checkIn: CheckIn) => ({
  id: checkIn.id,
  dueAt: checkIn.dueAt,
  ...(checkIn.details ? { details: checkIn.details } : {}),
  ...(checkIn.alertedAt ? { alertedAt: checkIn.alertedAt } : {}),
});

/** gRPC API of the safety service (packages/contracts/proto/chronos/safety/v1). */
@Controller()
export class SafetyController {
  readonly #runtime: SafetyRuntime;
  readonly #logger: Logger;

  constructor(
    @Inject(SAFETY_RUNTIME) runtime: SafetyRuntime,
    @Inject(SERVICE_LOGGER) logger: Logger,
  ) {
    this.#runtime = runtime;
    this.#logger = logger;
  }

  @GrpcMethod('SafetyService', 'GetSafety')
  async getSafety(request: unknown): Promise<object> {
    const parsed = account.safeParse(request);
    if (!parsed.success) throw invalid();
    const accountId = parsed.data.accountId.toLowerCase();
    const [contact, checkIn] = await Promise.all([
      this.#runtime.contacts.get(accountId),
      this.#runtime.checkIns.open(accountId),
    ]);
    return {
      ...(contact ? { contact: toProto(contact) } : {}),
      ...(checkIn ? { checkIn: checkInToProto(checkIn) } : {}),
    };
  }

  @GrpcMethod('SafetyService', 'SetTrustedContact')
  async setTrustedContact(request: unknown): Promise<object> {
    const parsed = setContact.safeParse(request);
    if (!parsed.success) throw invalid();
    const { accountId, ...contact } = parsed.data;
    try {
      const saved = await this.#runtime.contacts.set(accountId.toLowerCase(), contact, (token) =>
        this.#runtime.email.send(
          invitationEmail({
            to: contact.contactEmail,
            contactName: contact.contactName,
            memberName: contact.memberName,
            link: new URL(`/safety/confirm#${token}`, this.#runtime.webBaseUrl).toString(),
          }),
        ),
      );
      this.#logger.info('trusted contact invited');
      return { contact: toProto(saved) };
    } catch (err) {
      if (err instanceof TooManyInvitations) {
        throw new DomainError('resource_exhausted', 'Too many invitations today.');
      }
      throw err;
    }
  }

  @GrpcMethod('SafetyService', 'ConfirmTrustedContact')
  async confirmTrustedContact(request: unknown): Promise<object> {
    const parsed = confirm.safeParse(request);
    if (!parsed.success) throw new DomainError('not_found', 'Link not found.');
    const memberName = await this.#runtime.contacts.confirm(parsed.data.token);
    if (memberName === undefined) throw new DomainError('not_found', 'Link not found.');
    this.#logger.info('trusted contact agreed');
    return { memberName };
  }

  @GrpcMethod('SafetyService', 'RemoveTrustedContact')
  async removeTrustedContact(request: unknown): Promise<object> {
    const parsed = account.safeParse(request);
    if (!parsed.success) throw invalid();
    await this.#runtime.contacts.remove(parsed.data.accountId.toLowerCase());
    return {};
  }

  @GrpcMethod('SafetyService', 'StartCheckIn')
  async startCheckIn(request: unknown): Promise<object> {
    const parsed = startCheckIn.safeParse(request);
    if (!parsed.success) throw invalid();
    const { accountId, dueAt, details, shareNow } = parsed.data;
    const wait = dueAt.getTime() - this.#runtime.now().getTime();
    if (wait < CHECK_IN_MIN_MS || wait > CHECK_IN_MAX_MS) throw invalid();
    const runtime = this.#runtime;
    try {
      const checkIn = await runtime.checkIns.start(
        accountId.toLowerCase(),
        { dueAt, ...(details ? { details } : {}) },
        shareNow
          ? (recipient, started) =>
              runtime.email.send(
                plansEmail({
                  to: recipient.email,
                  memberName: recipient.memberName,
                  dueAt: runtime.formatTime(started.dueAt),
                  ...(started.details ? { details: started.details } : {}),
                }),
              )
          : undefined,
      );
      this.#logger.info({ shared: shareNow }, 'check-in started');
      return { checkIn: checkInToProto(checkIn) };
    } catch (err) {
      if (err instanceof NoConfirmedContact) {
        throw new DomainError('failed_precondition', 'No trusted contact has agreed yet.');
      }
      if (err instanceof CheckInAlreadyOpen) {
        throw new DomainError('already_exists', 'A check-in is already open.');
      }
      throw err;
    }
  }

  @GrpcMethod('SafetyService', 'CheckInSafe')
  async checkInSafe(request: unknown): Promise<object> {
    const parsed = account.safeParse(request);
    if (!parsed.success) throw invalid();
    await this.#runtime.checkIns.safe(parsed.data.accountId.toLowerCase(), (recipient) =>
      this.#runtime.email.send(
        allClearEmail({ to: recipient.email, memberName: recipient.memberName }),
      ),
    );
    return {};
  }

  @GrpcMethod('SafetyService', 'CancelCheckIn')
  async cancelCheckIn(request: unknown): Promise<object> {
    const parsed = account.safeParse(request);
    if (!parsed.success) throw invalid();
    await this.#runtime.checkIns.cancel(parsed.data.accountId.toLowerCase());
    return {};
  }
}
