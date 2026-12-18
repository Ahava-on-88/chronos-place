import type { Logger } from '@chronos/logger';
import { grpcClientCredentials, type ServiceConfig } from '@chronos/service-kit';
import { AccountStatus } from '@chronos/contracts/identity';
import { redisFromConfig } from '@chronos/redis';
import type { Redis } from 'ioredis';
import type { AccountInfo, AccountState } from './auth/guard.js';
import { type RefreshLock, RedisRefreshLock } from './auth/refresh-lock.js';
import { SigningKeyCache } from './auth/signing-keys.js';
import { PersistedOperations } from './limits/persisted-operations.js';
import { type RateLimitStore, RateLimiter, RedisRateLimitStore } from './limits/rate-limit.js';
import { DEVELOPMENT_ENVIRONMENTS, type gatewayConfig } from './config.js';
import { IdentityClient } from './identity/identity-client.js';
import { IDENTITY_PROTO } from './identity/proto.js';
import { DisclosureClient } from './disclosure/disclosure-client.js';
import { DiscoveryClient } from './discovery/discovery-client.js';
import { MatchingClient } from './matching/matching-client.js';
import { MessagingClient } from './messaging/messaging-client.js';
import { ModerationClient } from './moderation/moderation-client.js';
import { PaymentsClient } from './payments/payments-client.js';
import { Plans } from './plans/plans.js';
import type { NudgeHub } from './chat/nudge-hub.js';
import { RedisNudgeHub } from './chat/nudge-hub.js';
import { ProfileClient } from './profile/profile-client.js';
import { SafetyClient } from './safety/safety-client.js';

export type GatewayConfig = ServiceConfig<typeof gatewayConfig>;

/**
 * How long an account's state and verified flag are cached for the guard. Onboarding and consent
 * mutations clear it, so a withdrawn biometric consent closes the verified gate at once.
 */
export const ACCOUNT_STATE_TTL_MS = 15_000;

export interface GatewayRuntime {
  identity: IdentityClient;
  profile: ProfileClient;
  disclosure: DisclosureClient;
  matching: MatchingClient;
  discovery: DiscoveryClient;
  messaging: MessagingClient;
  moderation: ModerationClient;
  payments: PaymentsClient;
  /** Trusted contacts and check-ins (M5.7). */
  safety: SafetyClient;
  /** A member's plan and its limits (M6.3). Safety features never read it. */
  plans: Plans;
  /** The key apps seal report evidence to; undefined only in development without one. */
  moderationKey: { keyId: string; publicKey: string } | undefined;
  /** Chat nudges for members with a socket open on this replica (ADR-0029 g). */
  nudges: NudgeHub;
  /** Origins allowed to open the chat socket; undefined only in development. */
  chatSocketOrigins: readonly string[] | undefined;
  keys: SigningKeyCache;
  /** State and verified flag of an account, cached briefly for the guard. */
  accountInfo: (accountId: string) => Promise<AccountInfo>;
  forgetAccountState: (accountId: string) => void;
  refreshLock: RefreshLock;
  rateLimiter: RateLimiter;
  /** Approved operations; undefined only in development without a manifest. */
  persistedOperations: PersistedOperations | undefined;
  /** True outside development: only approved operations run. */
  enforcePersistedOperations: boolean;
  close: () => Promise<void>;
}

const stateOf = (status: AccountStatus): AccountState =>
  status === AccountStatus.ACCOUNT_STATUS_ACTIVE
    ? 'active'
    : status === AccountStatus.ACCOUNT_STATUS_PENDING_ONBOARDING
      ? 'pending_onboarding'
      : 'unavailable';

export function createGatewayRuntime(
  config: GatewayConfig,
  logger: Logger,
  overrides: {
    identity?: IdentityClient;
    profile?: ProfileClient;
    disclosure?: DisclosureClient;
    matching?: MatchingClient;
    discovery?: DiscoveryClient;
    messaging?: MessagingClient;
    moderation?: ModerationClient;
    payments?: PaymentsClient;
    safety?: SafetyClient;
    nudges?: NudgeHub;
    refreshLock?: RefreshLock;
    rateLimitStore?: RateLimitStore;
    persistedOperations?: PersistedOperations;
    /** Tests switch on production's enforcement without production's mTLS setup. */
    enforcePersistedOperations?: boolean;
  } = {},
): GatewayRuntime {
  const identity =
    overrides.identity ??
    new IdentityClient({
      address: config.IDENTITY_GRPC_ADDRESS,
      protoPath: IDENTITY_PROTO,
      credentials: grpcClientCredentials(config, 'identity'),
    });
  const profile =
    overrides.profile ??
    new ProfileClient({
      address: config.PROFILE_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'profile'),
    });
  const disclosure =
    overrides.disclosure ??
    new DisclosureClient({
      address: config.DISCLOSURE_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'disclosure-service'),
    });
  const matching =
    overrides.matching ??
    new MatchingClient({
      address: config.MATCHING_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'matching'),
    });
  const discoveryClient =
    overrides.discovery ??
    new DiscoveryClient({
      address: config.DISCOVERY_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'discovery'),
    });
  const messaging =
    overrides.messaging ??
    new MessagingClient({
      address: config.MESSAGING_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'messaging'),
    });
  const moderation =
    overrides.moderation ??
    new ModerationClient({
      address: config.MODERATION_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'moderation'),
    });
  const payments =
    overrides.payments ??
    new PaymentsClient({
      address: config.PAYMENTS_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'payments'),
    });
  const safety =
    overrides.safety ??
    new SafetyClient({
      address: config.SAFETY_GRPC_ADDRESS,
      credentials: grpcClientCredentials(config, 'safety'),
    });
  const keys = new SigningKeyCache({
    fetch: async () =>
      (await identity.call<{ keys: { kid: string; jwkJson: string }[] }>('getSigningKeys', {}))
        .keys,
  });

  const development = (DEVELOPMENT_ENVIRONMENTS as readonly string[]).includes(config.NODE_ENV);
  const persistedOperations =
    overrides.persistedOperations ??
    (config.PERSISTED_OPERATIONS_PATH === undefined
      ? undefined
      : PersistedOperations.fromFile(config.PERSISTED_OPERATIONS_PATH));
  if (!development && persistedOperations === undefined) {
    throw new Error('PERSISTED_OPERATIONS_PATH is required outside development');
  }
  const moderationKey =
    config.MODERATION_KEY_ID && config.MODERATION_PUBLIC_KEY
      ? { keyId: config.MODERATION_KEY_ID, publicKey: config.MODERATION_PUBLIC_KEY }
      : undefined;
  if (!development && moderationKey === undefined) {
    throw new Error('MODERATION_KEY_ID and MODERATION_PUBLIC_KEY are required outside development');
  }
  if (!development && config.CHAT_SOCKET_ORIGINS === undefined) {
    throw new Error('CHAT_SOCKET_ORIGINS is required outside development');
  }
  const nudges =
    overrides.nudges ??
    new RedisNudgeHub(
      redisFromConfig(config.REDIS_URL.reveal(), config, { maxRetriesPerRequest: null }),
      logger,
    );

  const needsRedis = !overrides.refreshLock || !overrides.rateLimitStore;
  const redis = needsRedis
    ? redisFromConfig(config.REDIS_URL.reveal(), config, { maxRetriesPerRequest: 2 })
    : undefined;
  const refreshLock = overrides.refreshLock ?? new RedisRefreshLock(redis as Redis);
  const rateLimitStore = overrides.rateLimitStore ?? new RedisRateLimitStore(redis as Redis);
  const rateLimiter = new RateLimiter(
    rateLimitStore,
    Buffer.from(config.RATE_LIMIT_HASH_KEY.reveal(), 'base64'),
  );
  const plans = new Plans({ payments, store: rateLimitStore, logger });

  const states = new Map<string, { info: AccountInfo; at: number }>();
  const accountInfo = async (accountId: string): Promise<AccountInfo> => {
    const cached = states.get(accountId);
    if (cached && Date.now() - cached.at < ACCOUNT_STATE_TTL_MS) return cached.info;
    try {
      const { account } = await identity.call<{
        account: { status: AccountStatus; verified: boolean };
      }>('getAccount', { accountId });
      const info: AccountInfo = { state: stateOf(account.status), verified: account.verified };
      states.set(accountId, { info, at: Date.now() });
      if (states.size > 50_000) states.clear();
      return info;
    } catch (err) {
      logger.warn({ err }, 'account state lookup failed');
      return { state: 'unavailable', verified: false };
    }
  };

  return {
    identity,
    profile,
    disclosure,
    matching,
    discovery: discoveryClient,
    messaging,
    moderation,
    payments,
    safety,
    plans,
    moderationKey,
    nudges,
    chatSocketOrigins: config.CHAT_SOCKET_ORIGINS,
    keys,
    accountInfo,
    forgetAccountState: (accountId) => states.delete(accountId),
    refreshLock,
    rateLimiter,
    persistedOperations,
    enforcePersistedOperations: overrides.enforcePersistedOperations ?? !development,
    close: async () => {
      identity.close();
      profile.close();
      disclosure.close();
      matching.close();
      discoveryClient.close();
      messaging.close();
      moderation.close();
      payments.close();
      safety.close();
      await nudges.close();
      redis?.disconnect();
    },
  };
}
