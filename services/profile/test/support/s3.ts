import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { loadConfig } from '@chronos/config';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { z } from 'zod';
import { createS3Client } from '../../src/photos/photo-storage.js';

export interface TestS3 {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  uploadBucket: string;
  mediaBucket: string;
  client: S3Client;
  stop: () => Promise<void>;
}

/**
 * SeaweedFS, the local S3 store (ADR-0013). Uses TEST_S3_ENDPOINT when set (with
 * TEST_S3_ACCESS_KEY and TEST_S3_SECRET_KEY), otherwise starts SeaweedFS in Docker. The buckets
 * are fixed (SeaweedFS reserves volumes per bucket); keys must be unique per run.
 */
export async function startTestS3(): Promise<TestS3> {
  const env = loadConfig(
    z.object({
      TEST_S3_ENDPOINT: z.string().optional(),
      TEST_S3_ACCESS_KEY: z.string().default('synthetictestkey'),
      TEST_S3_SECRET_KEY: z.string().default('synthetictestsecretvalue0123456789'),
    }),
  );
  const accessKeyId = env.TEST_S3_ACCESS_KEY;
  const secretAccessKey = env.TEST_S3_SECRET_KEY;
  let container: StartedTestContainer | undefined;
  let endpoint = env.TEST_S3_ENDPOINT;
  if (!endpoint) {
    // 4.01's filer sometimes never learned where freshly grown volumes were, so every read failed
    // with "volume N not found" (seen in CI); a current release is used instead.
    container = await new GenericContainer('chrislusf/seaweedfs:4.57')
      // Each bucket is its own collection and claims several volumes on first write; the default
      // eight volume slots can run out with two buckets, and writes then fail with a 500. Small
      // volumes and plenty of slots avoid that (nothing is preallocated, so disk use stays small).
      .withCommand([
        'server',
        '-s3',
        '-s3.port=8333',
        '-ip.bind=0.0.0.0',
        '-volume.max=64',
        '-master.volumeSizeLimitMB=64',
      ])
      .withEnvironment({ AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey })
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
    endpoint = `http://${container.getHost()}:${String(container.getMappedPort(8333))}`;
  }
  const client = createS3Client({
    endpoint,
    region: 'af-south-1',
    credentials: { accessKeyId, secretAccessKey },
  });
  const uploadBucket = 'test-photo-uploads';
  const mediaBucket = 'test-photo-media';
  for (const Bucket of [uploadBucket, mediaBucket]) {
    await client.send(new CreateBucketCommand({ Bucket })).catch((error: unknown) => {
      const name = (error as { name?: string }).name;
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
    });
  }
  try {
    for (const Bucket of [uploadBucket, mediaBucket]) await waitUntilWritable(client, Bucket);
  } catch (error) {
    // Keep the store's own account of why it refused, so a CI failure can be diagnosed.
    if (container) {
      const logs = await recentLogs(container);
      await container.stop();
      throw new Error(`the test S3 store never became writable; its last log lines:\n${logs}`, {
        cause: error,
      });
    }
    throw error;
  }
  return {
    endpoint,
    accessKeyId,
    secretAccessKey,
    uploadBucket,
    mediaBucket,
    client,
    stop: async () => {
      client.destroy();
      await container?.stop();
    },
  };
}

/**
 * SeaweedFS opens its S3 port before its volume servers are ready: right after start, the first
 * writes to a new bucket, and the first reads back from it, can fail with a 500 (the intermittent
 * CI failures in the photo and erasure tests). Wait until several small objects, spread over the
 * bucket's new volumes, can be written, read back and deleted, then carry on.
 */
async function waitUntilWritable(client: S3Client, Bucket: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const keys = Array.from({ length: 8 }, () => `readiness-probe-${crypto.randomUUID()}`);
    try {
      for (const Key of keys)
        await client.send(new PutObjectCommand({ Bucket, Key, Body: 'ready' }));
      for (const Key of keys) {
        const object = await client.send(new GetObjectCommand({ Bucket, Key }));
        await object.Body?.transformToByteArray();
      }
      for (const Key of keys) await client.send(new DeleteObjectCommand({ Bucket, Key }));
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

/** The last lines the container has logged (synthetic test data only). */
async function recentLogs(container: StartedTestContainer): Promise<string> {
  const stream = await container.logs({ tail: 80 });
  const lines: string[] = [];
  stream.on('data', (chunk: Buffer | string) => lines.push(chunk.toString()));
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  stream.destroy();
  return lines.join('');
}
