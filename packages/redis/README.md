# @chronos/redis

The Redis client every service uses (ADR-0033). Services call `redisFromConfig` and never build an `ioredis` client themselves.

- **Deployed:** with `REDIS_IAM_USER` and `REDIS_IAM_CACHE_NAME` set, the client signs in to ElastiCache with the pod's AWS identity. Before each connection attempt it signs a short-lived token (15 minutes, reused for 10) with the AWS SDK's own SigV4 signer, so no password exists anywhere. ElastiCache closes these connections after 12 hours; the client reconnects and signs in again by itself. IAM sign-in needs a `rediss://` `REDIS_URL`.
- **Locally and in tests:** neither is set and `REDIS_URL` is used as given.
- Setting one of the two without the other is an error at startup.

Add `...redisIamConfig` to a service's config next to `REDIS_URL`; `AWS_REGION` already comes from the shared base settings.

No health data is ever stored in Redis (CLAUDE.md rule 3).

## Tests

```sh
pnpm --filter @chronos/redis test                # token signing, checked against an independent SigV4 computation
pnpm --filter @chronos/redis test:integration    # sign-in, token change and reconnect against a real Redis (Testcontainers, or TEST_REDIS_URL)
```
