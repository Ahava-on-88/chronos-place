import { Redis } from 'ioredis';
// The standalone connector is not re-exported from the package root (CommonJS default export).
import standalone from 'ioredis/built/connectors/StandaloneConnector.js';

// Node gives the CommonJS exports object; some loaders (vitest) unwrap `default` already.
type Connector = typeof standalone.default;
const loaded: { default?: Connector } = standalone;
const StandaloneConnector: Connector = loaded.default ?? (standalone as unknown as Connector);
type Emitter = (type: string, err: Error) => void;

/** Where sign-in tokens come from: an IamTokenSource, or a stub in tests. */
export interface TokenSource {
  readonly user: string;
  token: () => Promise<string>;
}

/** The client options services use. */
export interface ClientOptions {
  maxRetriesPerRequest?: number | null;
  lazyConnect?: boolean;
}

/**
 * A Redis client (ADR-0033). With a token source it signs in with AWS IAM: before every connection
 * attempt the connector fetches a fresh token and sets it as the AUTH password, so a reconnect
 * (ElastiCache closes IAM connections after 12 hours) signs in again by itself. TLS comes from a
 * `rediss://` URL, which `redisFromConfig` requires with IAM. Without a token source, the URL is
 * used as given (local Redis).
 */
export function createRedis(url: string, options: ClientOptions = {}, iam?: TokenSource): Redis {
  if (!iam) return new Redis(url, options);
  const tokens = iam;
  // The connector needs the client it belongs to, which exists only once it is constructed.
  const created: { client?: Redis } = {};

  class IamConnector extends StandaloneConnector {
    // ioredis types a custom connector's options as unknown; it passes its own options here.
    constructor(connectorOptions: unknown) {
      super(connectorOptions as ConstructorParameters<typeof StandaloneConnector>[0]);
    }

    override async connect(emit: Emitter) {
      const token = await tokens.token();
      const client = created.client;
      if (client) {
        client.options.username = tokens.user;
        client.options.password = token;
        // This attempt's handshake reads the condition computed before connect() was called.
        if (client.condition) client.condition.auth = [tokens.user, token];
      }
      return super.connect(emit);
    }
  }

  const client = new Redis(url, {
    ...options,
    username: iam.user,
    Connector: IamConnector,
  });
  // connect() awaits the token before it reads this, so the first attempt (started inside the
  // constructor) still sees the client.
  created.client = client;
  return client;
}
