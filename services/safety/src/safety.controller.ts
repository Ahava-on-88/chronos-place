import type { Logger } from '@chronos/logger';
import { DomainError, SERVICE_LOGGER } from '@chronos/service-kit';
import { Controller, Inject } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { z } from 'zod';
import { type Contact, TooManyInvitations } from './contact-store.js';
import { emailHint } from './contact-hint.js';
import { invitationEmail } from './email/messages.js';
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
const confirm = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

const invalid = () => new DomainError('invalid_argument', 'Invalid request.');

const toProto = (contact: Contact) => ({
  name: contact.name,
  emailHint: emailHint(contact.email),
  ...(contact.confirmedAt ? { confirmedAt: contact.confirmedAt } : {}),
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
    const contact = await this.#runtime.contacts.get(parsed.data.accountId.toLowerCase());
    return contact ? { contact: toProto(contact) } : {};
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
}
