import { CHAT_LIMITS } from '@chronos/contracts/chat';
import type { Logger } from '@chronos/logger';
import type {
  EnvelopeKind,
  KeyBundle,
  MessagingStore,
  NewEnvelope,
  PublishRefusal,
  SignedKey,
  StoredEnvelope,
} from './messaging-store.js';
import type { Nudges } from './nudges.js';
import { MatchingUnavailable, type Relationships } from './relationships.js';

/** Outcomes the controller maps to gRPC codes with fixed messages (never "they blocked you"). */
export type Refusal =
  | PublishRefusal
  /** Not an active, unblocked match, or no device to talk to. */
  | 'not_found'
  /** The device named is not the current one: claim keys again or republish. */
  | 'device_changed'
  /** Matching could not say; we refuse rather than allow (ADR-0029 d). */
  | 'unavailable'
  /** An attachment over its kind's limit (ADR-0032 f). */
  | 'too_large';

export class Refused extends Error {
  readonly reason: Refusal;
  constructor(reason: Refusal) {
    super(reason);
    this.reason = reason;
  }
}

/** ADR-0029: the key directory and relay, with matching asked before anything moves. */
export class MessagingService {
  readonly #store: MessagingStore;
  readonly #relationships: Relationships;
  readonly #nudges: Nudges;
  readonly #logger: Logger;

  constructor(deps: {
    store: MessagingStore;
    relationships: Relationships;
    nudges: Nudges;
    logger: Logger;
  }) {
    this.#store = deps.store;
    this.#relationships = deps.relationships;
    this.#nudges = deps.nudges;
    this.#logger = deps.logger;
  }

  async publishKeys(input: {
    accountId: string;
    identityKey: string;
    signingKey: string;
    fallbackKey: SignedKey | undefined;
    oneTimeKeys: readonly SignedKey[];
  }): Promise<{ deviceId: string; oneTimeKeyCount: number; replaced: boolean }> {
    const result = await this.#store.publishKeys({
      ...input,
      maxOneTimeKeys: CHAT_LIMITS.maxOneTimeKeys,
    });
    if ('refused' in result) throw new Refused(result.refused);
    return result;
  }

  async claimBundle(accountId: string, otherAccountId: string): Promise<KeyBundle> {
    await this.#matchOrRefuse(accountId, otherAccountId);
    const bundle = await this.#store.claimBundle(otherAccountId);
    if (!bundle) throw new Refused('not_found');
    return bundle;
  }

  async send(input: Omit<NewEnvelope, 'matchId'>): Promise<{ id: string; sentAt: Date }> {
    const own = await this.#store.device(input.senderAccountId);
    if (own?.id !== input.senderDeviceId) throw new Refused('device_changed');
    const matchId = await this.#matchOrRefuse(input.senderAccountId, input.recipientAccountId);
    const stored = await this.#store.send({ ...input, matchId }, CHAT_LIMITS.envelopeTtlDays);
    if (stored === 'device_changed') {
      // No device at all means there is nobody to talk to yet.
      const theirs = await this.#store.device(input.recipientAccountId);
      throw new Refused(theirs ? 'device_changed' : 'not_found');
    }
    if (stored.created) await this.#nudges.waiting(input.recipientAccountId);
    return { id: stored.id, sentAt: stored.sentAt };
  }

  /**
   * One page of the device's envelopes. Envelopes from a member the viewer may no longer hear from
   * (match ended, blocked either way) are deleted and left out, even before the event arrives.
   */
  async list(
    accountId: string,
    deviceId: string,
    pageSize: number,
    after?: { sentAt: Date; id: string },
  ): Promise<{ envelopes: StoredEnvelope[]; last: StoredEnvelope | undefined; more: boolean }> {
    const own = await this.#store.device(accountId);
    if (own?.id !== deviceId) throw new Refused('device_changed');
    const rows = await this.#store.inbox(deviceId, pageSize + 1, after);
    const page = rows.slice(0, pageSize);
    const allowed = new Map<string, string | undefined>();
    for (const sender of new Set(page.map((e) => e.senderAccountId))) {
      allowed.set(sender, await this.#activeMatch(accountId, sender));
    }
    const keep = page.filter((e) => allowed.get(e.senderAccountId) === e.matchId);
    const dropped = page.filter((e) => allowed.get(e.senderAccountId) !== e.matchId);
    if (dropped.length > 0) {
      const n = await this.#store.drop(dropped.map((e) => e.id));
      this.#logger.info({ dropped: n }, 'envelopes dropped: no longer an active match');
    }
    return { envelopes: keep, last: page.at(-1), more: rows.length > pageSize };
  }

  ack(accountId: string, deviceId: string, ids: readonly string[]): Promise<number> {
    return this.#store.ack(accountId, deviceId, ids);
  }

  async #activeMatch(accountId: string, other: string): Promise<string | undefined> {
    try {
      return await this.#relationships.activeMatch(accountId, other);
    } catch (err) {
      if (err instanceof MatchingUnavailable) throw new Refused('unavailable');
      throw err;
    }
  }

  async #matchOrRefuse(accountId: string, other: string): Promise<string> {
    const matchId = await this.#activeMatch(accountId, other);
    if (matchId === undefined) throw new Refused('not_found');
    return matchId;
  }
}

export type { EnvelopeKind };
