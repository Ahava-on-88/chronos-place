import { createHash, createHmac, type Hash } from 'node:crypto';
import { SignatureV4 } from '@smithy/signature-v4';

/** AWS credentials, as the default provider chain resolves them (IRSA or EKS Pod Identity). */
export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiration?: Date;
}
export type CredentialProvider = () => Promise<AwsCredentials>;

export interface IamAuthOptions {
  /** ElastiCache user id, equal to its user name for IAM users. */
  user: string;
  /** Serverless cache name (or replication group id with `serverless: false`). */
  cacheName: string;
  region: string;
  credentials: CredentialProvider;
  serverless?: boolean;
  now?: () => Date;
}

/** A token is accepted for 15 minutes; a fresh one is signed well before that. */
export const TOKEN_LIFETIME_SECONDS = 900;
export const TOKEN_REUSE_MS = 10 * 60_000;

type Source = string | ArrayBuffer | ArrayBufferView;
const bytes = (data: Source): string | Uint8Array =>
  typeof data === 'string'
    ? data
    : data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

/** URI encoding as SigV4 does it (RFC 3986: also !'()*). */
const rfc3986 = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** SHA-256 for the signer, from node:crypto (no extra dependency). */
class Sha256 {
  #hash: Hash | ReturnType<typeof createHmac>;
  readonly #secret: string | Uint8Array | undefined;

  constructor(secret?: Source) {
    this.#secret = secret === undefined ? undefined : bytes(secret);
    const key = this.#secret;
    this.#hash = key === undefined ? createHash('sha256') : createHmac('sha256', key);
  }

  update(data: Source): void {
    this.#hash.update(bytes(data));
  }

  digest(): Promise<Uint8Array> {
    return Promise.resolve(new Uint8Array(this.#hash.digest()));
  }

  reset(): void {
    this.#hash =
      this.#secret === undefined ? createHash('sha256') : createHmac('sha256', this.#secret);
  }
}

/**
 * Signs ElastiCache IAM sign-in tokens (ADR-0033): a SigV4 presigned `connect` request, sent as
 * the password. Nothing secret is stored: the token is made from the pod's role credentials and
 * expires after 15 minutes. Tokens are reused for 10 minutes so reconnects don't each sign.
 */
export class IamTokenSource {
  readonly #options: IamAuthOptions;
  readonly #signer: SignatureV4;
  #cached: { token: string; at: number } | undefined;
  #pending: Promise<string> | undefined;

  constructor(options: IamAuthOptions) {
    this.#options = options;
    this.#signer = new SignatureV4({
      service: 'elasticache',
      region: options.region,
      credentials: options.credentials,
      sha256: Sha256,
    });
  }

  get user(): string {
    return this.#options.user;
  }

  /** A token that is valid for at least five more minutes. */
  async token(): Promise<string> {
    const now = (this.#options.now ?? (() => new Date()))().getTime();
    if (this.#cached && now - this.#cached.at < TOKEN_REUSE_MS) return this.#cached.token;
    this.#pending ??= this.#sign(now).finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  async #sign(now: number): Promise<string> {
    const { cacheName, user, serverless = true } = this.#options;
    const query: Record<string, string> = { Action: 'connect', User: user };
    if (serverless) query['ResourceType'] = 'ServerlessCache';
    const signed = await this.#signer.presign(
      {
        method: 'GET',
        protocol: 'http:',
        hostname: cacheName,
        path: '/',
        query,
        headers: { host: cacheName },
      },
      { expiresIn: TOKEN_LIFETIME_SECONDS, signingDate: new Date(now) },
    );
    const params = Object.entries(signed.query ?? {})
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([key, value]) => `${rfc3986(key)}=${rfc3986(value)}`)
      .join('&');
    const token = `${cacheName}/?${params}`;
    this.#cached = { token, at: now };
    return token;
  }
}
