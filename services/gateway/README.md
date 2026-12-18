# @chronos/gateway

The GraphQL front door for the member app (TASKS M1.3, [ADR-0021](../../docs/adr/0021-graphql-gateway.md)). It serves `packages/contracts/graphql/schema.graphql` at `/graphql`. The web app reaches it through its same-origin `/api/graphql` rewrite. It stores nothing; it calls services over gRPC.

- Sessions live in `HttpOnly`, `SameSite=Strict` cookies only. Tokens never reach browser JavaScript.
- Without a session, only `requestOtp`, `verifyOtp` and `refreshSession` work. Before onboarding is finished, only the onboarding steps work.
- Selfie verification ([ADR-0022](../../docs/adr/0022-liveness-verification.md)): captures are posted as JSON to `POST /verification/capture` (signed-in, onboarded members; at most 3 MB of images; `Cache-Control: no-store`). Fields in `VERIFIED_FIELDS` answer `VERIFICATION_REQUIRED` until the member is verified.
- Chat ([ADR-0029](../../docs/adr/0029-messaging-key-directory-and-relay.md)): the chat fields pass public keys and base64 ciphertext through to messaging, and never look inside.
  - A match id is turned into the other member through matching's `GetMatch`, and messaging checks the match again.
  - Every refusal (not your match, unmatched, blocked, no device yet) gives the same `NOT_FOUND`. A stale device gives `CHAT_DEVICE_CHANGED`.
  - Sends are limited to 30 a minute per member.
- Chat socket: `/graphql/ws`, using the `graphql-ws` protocol. It runs only `subscription { chatWaiting }`, which says that messages are waiting and nothing else.
  - It opens only from an allowed `Origin` (browsers send cookies with WebSockets from any site), with a valid session cookie, for an active, verified member, with at most 5 sockets per member on each replica.
  - It closes when the access token expires (the app reconnects after refreshing), and when a nudge finds the member no longer allowed.
  - Nudges arrive from messaging through Redis (`chronos:chat:waiting:v1`), and name the recipient only.
- Reports ([ADR-0031](../../docs/adr/0031-reports-with-sealed-evidence.md)):
  - `report` needs only sign-in, never the selfie check.
  - Evidence arrives sealed and is passed on as bytes. It must be sealed to the current moderation key and be at most 256 KiB.
  - The match is resolved through matching. With `block: true`, the block happens after the report is stored.
  - Members can send 10 reports an hour.
- Errors carry known codes and fixed messages only.
- Limits: 300 requests a minute per IP and 600 per account, a query depth of 10 and complexity of 1,000, and size caps. Outside development, only approved operations run.

## Configuration

Shared settings come from `@chronos/service-kit`. The gateway's own settings (`src/config.ts`):

| Variable                                     | Default           | Notes                                                                                                                                                                                                                                                 |
| -------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IDENTITY_GRPC_ADDRESS`                      | `127.0.0.1:50052` | Identity's gRPC API.                                                                                                                                                                                                                                  |
| `PROFILE_GRPC_ADDRESS`                       | `127.0.0.1:50053` | Profile's gRPC API: `me`, `updateProfile`, `updatePreferences`, `profileCatalogue`, and the photo mutations (`createPhotoUpload`, `completePhotoUpload`, `reorderPhotos`, `deletePhoto`).                                                             |
| `DISCLOSURE_GRPC_ADDRESS`                    | `127.0.0.1:50055` | The Disclosure Service, the only door to health data: every health field and `shareHealthCard`.                                                                                                                                                       |
| `MATCHING_GRPC_ADDRESS`                      | `127.0.0.1:50056` | Matching (M3.1): `like`, `pass`, `unmatch`, `block`, `unblock`, `matches`, `blockedMembers`, and the match behind `shareHealthCard`. Liking someone the member cannot see answers as no match, without asking matching, so a block is never revealed. |
| `DISCOVERY_GRPC_ADDRESS`                     | `127.0.0.1:50057` | Discovery (M3.2): `feed`. Discovery gives ids in order; the cards come from profile, which applies blocks, private mode and distance rounding again. `feed.status` says why a feed is empty (`LOCATION_REQUIRED`, `PROFILE_REQUIRED`).                |
| `MESSAGING_GRPC_ADDRESS`                     | `127.0.0.1:50058` | Messaging (M4.2): the chat fields.                                                                                                                                                                                                                    |
| `MODERATION_GRPC_ADDRESS`                    | `127.0.0.1:50059` | Moderation (M4.5): `report`.                                                                                                                                                                                                                          |
| `PAYMENTS_GRPC_ADDRESS`                      | `127.0.0.1:50061` | Payments (M6.3): the member's plan for `me.tier` and the Free daily like limit (`LIKE_LIMIT_REACHED`). When payments cannot answer, the member is treated as Free. Safety, reporting, verification and privacy never read a plan.                     |
| `SAFETY_GRPC_ADDRESS`                        | `127.0.0.1:50062` | Date safety (M5.7, ADR-0034): `dateSafety`, the trusted contact and check-ins. Signing in is enough; `confirmTrustedContact` needs no sign-in, because the contact needn't be a member.                                                               |
| `MODERATION_KEY_ID`, `MODERATION_PUBLIC_KEY` | (unset)           | The key apps seal report evidence to (ADR-0031), served by `moderationKey`. Public, not secrets. Required outside development.                                                                                                                        |
| `CHAT_SOCKET_ORIGINS`                        | (unset)           | Comma-separated origins allowed to open the chat socket. Required outside development; development allows `localhost` and `127.0.0.1`.                                                                                                                |
| `REDIS_URL`                                  | (required)        | Refresh locks, rate limits, and chat nudges.                                                                                                                                                                                                          |
| `REDIS_IAM_USER`, `REDIS_IAM_CACHE_NAME`     | (unset)           | IAM sign-in to ElastiCache (ADR-0033), set together when deployed; `REDIS_URL` must then be `rediss://`. Unset locally.                                                                                                                               |
| `RATE_LIMIT_HASH_KEY`                        | (required)        | Base64, at least 32 bytes. Keyed hashes of IPs in rate-limit keys.                                                                                                                                                                                    |
| `PERSISTED_OPERATIONS_PATH`                  | (unset)           | The approved-operations manifest. Required outside development.                                                                                                                                                                                       |
| `GRAPHQL_PUBLIC_PATH`                        | `/api/graphql`    | The path the browser uses; the refresh cookie is scoped to it.                                                                                                                                                                                        |
| `COOKIE_SECURE`                              | `true`            | Only local HTTP development may set `false`.                                                                                                                                                                                                          |
| `TRUSTED_PROXY_HOPS`                         | `1`               | Proxies whose `X-Forwarded-For` entries are trusted.                                                                                                                                                                                                  |

## Tests

```sh
pnpm --filter @chronos/gateway test               # unit and HTTP end-to-end (against fake identity and profile gRPC servers)
pnpm --filter @chronos/gateway test:privacy       # leak harness over logs and responses
pnpm --filter @chronos/gateway test:integration   # Redis lock (Testcontainers, or TEST_REDIS_URL)
```

Outside development, mount `apps/web/src/graphql/persisted-operations.json` and point `PERSISTED_OPERATIONS_PATH` at it. Rebuild it with `pnpm --filter @chronos/web operations:gen` whenever the web app's operations change.
