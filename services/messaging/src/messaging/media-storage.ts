import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Where encrypted chat files live (ADR-0032): one private bucket, random keys, ciphertext only,
 * always application/octet-stream so storage never learns a file's kind.
 */
export class MediaStorageError extends Error {}

export interface MediaStorage {
  /** A presigned PUT accepting exactly this many bytes. */
  uploadUrl(key: string, byteLength: number, expiresInSeconds: number): Promise<string>;
  /** Whether the upload arrived (and its size matches). */
  exists(key: string, byteLength: number): Promise<boolean>;
  downloadUrl(key: string, expiresInSeconds: number): Promise<string>;
  /** Idempotent; throws if any object could not be deleted, so rows are kept and retried. */
  delete(keys: readonly string[]): Promise<void>;
}

const CONTENT_TYPE = 'application/octet-stream';

/** An S3 client fit for presigned browser uploads (see profile's photo-storage for why). */
export function createS3Client(options: {
  region: string;
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}): S3Client {
  return new S3Client({
    region: options.region,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
  });
}

export class S3MediaStorage implements MediaStorage {
  readonly #client: S3Client;
  readonly #public: S3Client;
  readonly #bucket: string;

  constructor(options: { client: S3Client; publicClient?: S3Client; bucket: string }) {
    this.#client = options.client;
    this.#public = options.publicClient ?? options.client;
    this.#bucket = options.bucket;
  }

  uploadUrl(key: string, byteLength: number, expiresIn: number): Promise<string> {
    return getSignedUrl(
      this.#public,
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        ContentType: CONTENT_TYPE,
        ContentLength: byteLength,
      }),
      { expiresIn, signableHeaders: new Set(['content-type', 'content-length']) },
    );
  }

  async exists(key: string, byteLength: number): Promise<boolean> {
    try {
      const head = await this.#client.send(
        new HeadObjectCommand({ Bucket: this.#bucket, Key: key }),
      );
      return head.ContentLength === byteLength;
    } catch (err) {
      if (err instanceof NotFound || (err as { name?: string }).name === 'NotFound') return false;
      throw err;
    }
  }

  downloadUrl(key: string, expiresIn: number): Promise<string> {
    return getSignedUrl(this.#public, new GetObjectCommand({ Bucket: this.#bucket, Key: key }), {
      expiresIn,
    });
  }

  async delete(keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      const result = await this.#client.send(
        new DeleteObjectsCommand({
          Bucket: this.#bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      if ((result.Errors?.length ?? 0) > 0)
        throw new MediaStorageError('some chat files could not be deleted');
    }
  }
}

/** In memory, for development without storage and for tests. */
export class InMemoryMediaStorage implements MediaStorage {
  readonly objects = new Map<string, number>();

  uploadUrl(key: string, byteLength: number, expiresIn: number): Promise<string> {
    return Promise.resolve(
      `https://storage.test/chat-media/${key}?length=${String(byteLength)}&expires=${String(expiresIn)}`,
    );
  }
  exists(key: string, byteLength: number): Promise<boolean> {
    return Promise.resolve(this.objects.get(key) === byteLength);
  }
  downloadUrl(key: string, expiresIn: number): Promise<string> {
    return Promise.resolve(
      `https://storage.test/chat-media/${key}?get&expires=${String(expiresIn)}`,
    );
  }
  delete(keys: readonly string[]): Promise<void> {
    for (const k of keys) this.objects.delete(k);
    return Promise.resolve();
  }
}
