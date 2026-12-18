import { createServer } from 'node:net';
import type { Logger } from '@chronos/logger';
import { bootstrapService, type RunningService } from '@chronos/service-kit';
import { createAppModule, type AppModuleOptions } from '../../src/app.module.js';
import { InMemoryRefreshLock, type RefreshLock } from '../../src/auth/refresh-lock.js';
import { gatewayConfig } from '../../src/config.js';
import type { PersistedOperations } from '../../src/limits/persisted-operations.js';
import { InMemoryRateLimitStore, type RateLimitStore } from '../../src/limits/rate-limit.js';
import { createGatewayRuntime } from '../../src/runtime.js';
import type { FakeIdentity } from './fake-identity.js';
import type { FakeDisclosure } from './fake-disclosure.js';
import type {
  FakeDiscovery,
  FakeMatching,
  FakeMessaging,
  FakeModeration,
  FakePayments,
  FakeSafety,
} from './fake-matching.js';
import { NudgeHub } from '../../src/chat/nudge-hub.js';
import type { FakeProfile } from './fake-profile.js';

export const freePort = (): Promise<number> =>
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

export interface TestGateway {
  url: string;
  service: RunningService;
}

export async function startGateway(
  identity: FakeIdentity,
  options: AppModuleOptions & {
    refreshLock?: RefreshLock;
    logger?: Logger;
    rateLimitStore?: RateLimitStore;
    persistedOperations?: PersistedOperations;
    enforcePersistedOperations?: boolean;
    profile?: FakeProfile;
    disclosure?: FakeDisclosure;
    matching?: FakeMatching;
    discovery?: FakeDiscovery;
    messaging?: FakeMessaging;
    moderation?: FakeModeration;
    payments?: FakePayments;
    safety?: FakeSafety;
    /** Nudges are fed by the test; never Redis. */
    nudges?: NudgeHub;
    env?: Record<string, string>;
  } = {},
): Promise<TestGateway> {
  const port = await freePort();
  const refreshLock = options.refreshLock ?? new InMemoryRefreshLock();
  const service = await bootstrapService({
    module: createAppModule({
      runtime: (config, logger) =>
        createGatewayRuntime(config, logger, {
          refreshLock,
          rateLimitStore: options.rateLimitStore ?? new InMemoryRateLimitStore(),
          nudges: options.nudges ?? new NudgeHub(),
          ...(options.persistedOperations
            ? { persistedOperations: options.persistedOperations }
            : {}),
          ...(options.enforcePersistedOperations !== undefined
            ? { enforcePersistedOperations: options.enforcePersistedOperations }
            : {}),
        }),
      ...(options.resolvers ? { resolvers: options.resolvers } : {}),
      ...(options.verifiedFields ? { verifiedFields: options.verifiedFields } : {}),
    }),
    extraConfig: gatewayConfig,
    env: {
      NODE_ENV: 'test',
      SERVICE_NAME: 'gateway',
      HTTP_PORT: String(port),
      // The kit always runs a gRPC health server; give each test gateway its own port.
      GRPC_PORT: String(await freePort()),
      SHUTDOWN_DRAIN_MS: '0',
      IDENTITY_GRPC_ADDRESS: `127.0.0.1:${String(identity.port)}`,
      // Nothing listens on port 1: profile calls fail as UNAVAILABLE unless a fake is given.
      PROFILE_GRPC_ADDRESS: `127.0.0.1:${String(options.profile?.port ?? 1)}`,
      DISCLOSURE_GRPC_ADDRESS: `127.0.0.1:${String(options.disclosure?.port ?? 1)}`,
      MATCHING_GRPC_ADDRESS: `127.0.0.1:${String(options.matching?.port ?? 1)}`,
      DISCOVERY_GRPC_ADDRESS: `127.0.0.1:${String(options.discovery?.port ?? 1)}`,
      MESSAGING_GRPC_ADDRESS: `127.0.0.1:${String(options.messaging?.port ?? 1)}`,
      MODERATION_GRPC_ADDRESS: `127.0.0.1:${String(options.moderation?.port ?? 1)}`,
      PAYMENTS_GRPC_ADDRESS: `127.0.0.1:${String(options.payments?.port ?? 1)}`,
      SAFETY_GRPC_ADDRESS: `127.0.0.1:${String(options.safety?.port ?? 1)}`,
      TRUSTED_PROXY_HOPS: '0',
      // Not contacted: the refresh lock is in memory in these tests.
      REDIS_URL: 'redis://127.0.0.1:1',
      RATE_LIMIT_HASH_KEY: 'c3ludGhldGljLXJhdGUtbGltaXQta2V5LWZvci10ZXN0cy0zMmI=',
      ...options.env,
    },
    ...(options.logger ? { logger: options.logger } : {}),
    onInvalidConfig: 'throw',
    installSignalHandlers: false,
    exit: () => undefined,
  });
  return { url: `http://127.0.0.1:${String(port)}/graphql`, service };
}

export interface GraphQLResponse {
  status: number;
  body: {
    data?: Record<string, unknown> | null;
    errors?: { message: string; extensions?: { code?: string } }[];
  };
  setCookies: string[];
  headers: Headers;
}

export async function gql(
  url: string,
  query: string,
  options: { variables?: object; cookie?: string; headers?: Record<string, string> } = {},
): Promise<GraphQLResponse> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...options.headers,
    },
    body: JSON.stringify({ query, variables: options.variables ?? {} }),
  });
  return {
    status: response.status,
    body: (await response.json()) as GraphQLResponse['body'],
    setCookies: response.headers.getSetCookie(),
    headers: response.headers,
  };
}

export const codes = (r: GraphQLResponse) => (r.body.errors ?? []).map((e) => e.extensions?.code);
