import { fileURLToPath } from 'node:url';
import {
  type ChannelCredentials,
  credentials,
  loadPackageDefinition,
  Metadata,
  type ServiceError,
} from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';

/** Whether two members may exchange keys and messages: an active match and no block either way. */
export interface Relationships {
  /** The active match id, or undefined when they may not talk. Throws if matching cannot say. */
  activeMatch(accountId: string, otherAccountId: string): Promise<string | undefined>;
  close?(): void;
}

/** Matching did not answer: callers refuse, never allow (ADR-0029 d). */
export class MatchingUnavailable extends Error {}

const MATCHING_PROTO = fileURLToPath(
  import.meta.resolve('@chronos/contracts/proto/chronos/matching/v1/matching.proto'),
);
const TIMEOUT_MS = 2_000;

type Unary = (
  request: object,
  metadata: Metadata,
  options: { deadline: Date },
  callback: (error: ServiceError | null, response: unknown) => void,
) => void;

/** Matching's GetRelationship over mTLS. Fails closed. */
export class MatchingRelationships implements Relationships {
  readonly #client: { getRelationship: Unary; close: () => void };

  constructor(
    address: string,
    channelCredentials: ChannelCredentials = credentials.createInsecure(),
  ) {
    const definition = loadSync(MATCHING_PROTO, {
      keepCase: false,
      longs: String,
      enums: Number,
      defaults: true,
    });
    const pkg = loadPackageDefinition(definition) as unknown as {
      chronos: {
        matching: { v1: { MatchingService: new (address: string, creds: unknown) => unknown } };
      };
    };
    this.#client = new pkg.chronos.matching.v1.MatchingService(address, channelCredentials) as {
      getRelationship: Unary;
      close: () => void;
    };
  }

  activeMatch(accountId: string, otherAccountId: string): Promise<string | undefined> {
    return new Promise((resolve, reject) => {
      this.#client.getRelationship(
        { accountId, otherAccountId },
        new Metadata(),
        { deadline: new Date(Date.now() + TIMEOUT_MS) },
        (error, response) => {
          if (error) {
            reject(new MatchingUnavailable());
            return;
          }
          const r = response as { blocked?: boolean; activeMatchId?: string };
          resolve(r.blocked === true || !r.activeMatchId ? undefined : r.activeMatchId);
        },
      );
    });
  }

  close(): void {
    this.#client.close();
  }
}
