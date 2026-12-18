# ADR-0033: Redis sign-in with AWS IAM, no password

Status: Accepted (2026-12-17; the product owner chose AWS sign-in over password rotation.)

## Context
- **ElastiCache users** (`infra/terraform/modules/elasticache`) signed in with a 64-character password kept in Secrets Manager. Nothing rotated it.
- **Checkov CKV2_AWS_57** fails because that secret has no rotation, which keeps the Terraform CI job red.
- **Two ways out:** rotate the password with a Lambda (one more function to run and watch, and every service must re-read the secret mid-flight), or let services sign in with their own AWS identity, which ElastiCache supports for Redis 7 and Valkey.
- **Gateway, identity, discovery and messaging** use Redis. No health data is ever stored there (CLAUDE.md rule 3); the cache still holds session locks and rate limits, so a leaked password matters.

## Decisions
- **a. IAM sign-in only.** The app user has `authentication_mode { type = "iam" }`; its id and name are the same, as IAM users require. No password exists, so there is nothing to store, rotate or leak. The `default` user stays off. The `random` provider, the Secrets Manager secret and the module's `secrets_kms_key_arn` input are removed.
- **b. Who may sign in.** The module creates one policy, `<cache>-connect`, allowing `elasticache:Connect` on the cache and the app user only. Each Redis-using service's AWS role (EKS Pod Identity) gets this policy when the service roles are built; nothing else does.
- **c. `@chronos/redis`, one client for every service.**
  - With `REDIS_IAM_USER` and `REDIS_IAM_CACHE_NAME` set (deployed), it signs a token for each connection attempt: a SigV4 presigned `connect` request for the serverless cache, valid 15 minutes, made with `@smithy/signature-v4` from the pod's credentials (the AWS SDK's default chain). A token is reused for 10 minutes, then a new one is signed.
  - ElastiCache closes IAM connections after 12 hours; the client reconnects and signs in again by itself.
  - IAM sign-in needs TLS, so it refuses a `REDIS_URL` that isn't `rediss://`. Half the settings set is an error, never ignored.
  - With neither set (local, tests), `REDIS_URL` is used as given, unchanged from before.
- **d. Dependencies.** `@smithy/signature-v4` and `@aws-sdk/credential-provider-node` are the AWS SDK's own signer and credential chain; no third-party SDK, nothing that phones home (rule 7).

## Consequences
- CKV2_AWS_57 no longer applies: the secret is gone.
- A service whose role lacks the policy can't reach Redis; readiness checks show it at deploy time.
- Signing a token is local work (no network call), so connecting is no slower.
- Moving to Valkey later (see the AWS setup runbook) keeps this design; only the engine changes.
