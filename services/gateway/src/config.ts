import { flag, redisUrl, secret } from '@chronos/config';
import { z } from 'zod';
import { redisIamConfig } from '@chronos/redis';

/** The gateway's own settings, merged with the kit's. */
export const gatewayConfig = {
  /** Refresh locks across replicas now; rate limits next (ADR-0021). */
  REDIS_URL: redisUrl,
  /** IAM sign-in to ElastiCache (ADR-0033). Unset locally. */
  ...redisIamConfig,
  /** Base64, at least 32 bytes: keyed hashes of IP addresses in rate-limit keys. */
  RATE_LIMIT_HASH_KEY: secret(32),
  /**
   * The approved-operations manifest built from the web app (ADR-0021, decision b). Required
   * outside development: only operations listed there run.
   */
  PERSISTED_OPERATIONS_PATH: z.string().min(1).optional(),
  /** host:port of the identity service's gRPC API. */
  IDENTITY_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50052'),
  /** host:port of the profile service's gRPC API (ADR-0023). */
  PROFILE_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50053'),
  /** host:port of the Disclosure Service's gRPC API, the only door to health data (M2.8). */
  DISCLOSURE_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50055'),
  /** host:port of the discovery service's gRPC API: the feed (M3.2). */
  DISCOVERY_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50057'),
  /** host:port of the matching service's gRPC API: likes, matches and blocks (M3.1). */
  MATCHING_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50056'),
  /** host:port of the messaging service's gRPC API: chat keys and envelopes (M4.2). */
  MESSAGING_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50058'),
  /** host:port of the moderation service's gRPC API: report intake (M4.5). */
  MODERATION_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50059'),
  /** host:port of the payments service's gRPC API: a member's plan (M6.3). */
  PAYMENTS_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50061'),
  /** host:port of the safety service's gRPC API: trusted contacts and check-ins (M5.7). */
  SAFETY_GRPC_ADDRESS: z
    .string()
    .regex(/^[A-Za-z0-9.-]+:\d{1,5}$/)
    .default('127.0.0.1:50062'),
  /**
   * The moderation key apps seal report evidence to (ADR-0031 b): its id, and the X25519 public key
   * in unpadded base64 (from `pnpm --filter @chronos/chat-crypto moderation:keygen`). Public, not a
   * secret. Required outside development; without it, reports go without evidence.
   */
  MODERATION_KEY_ID: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/)
    .optional(),
  MODERATION_PUBLIC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}$/)
    .optional(),
  /**
   * Origins whose pages may open the chat WebSocket (ADR-0029 g), comma-separated. Browsers send
   * cookies with a WebSocket from any site, so any other Origin is refused. Required outside
   * development; development allows the local web app.
   */
  CHAT_SOCKET_ORIGINS: z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url()).min(1))
    .optional(),
  /**
   * Path the browser uses for GraphQL, behind the web app's same-origin rewrite (ADR-0017).
   * The refresh cookie is scoped to it, so it is not sent with page requests.
   */
  GRAPHQL_PUBLIC_PATH: z.string().startsWith('/').default('/api/graphql'),
  /** Mark cookies Secure. Only local HTTP development may turn this off. */
  COOKIE_SECURE: flag.default(true),
  /** Proxies in front of the gateway whose X-Forwarded-For entries are trusted (edge, web app). */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
};

export const DEVELOPMENT_ENVIRONMENTS = ['local', 'test', 'development'] as const;
