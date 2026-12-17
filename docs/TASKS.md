# Chronos Place — Engineering Backlog

Work top to bottom. One task per branch and pull request. Each task lists acceptance criteria (AC). Milestones M0 to M3 are detailed; later milestones are outlined and will be broken down as earlier ones finish.

Tasks marked **[approval]** touch auth, crypto, the restricted zone, schemas or infrastructure: share a plan and wait for approval before coding.

---

## M0 — Foundations

### M0.1 Monorepo scaffold
- pnpm workspaces + Turborepo; folders per `CLAUDE.md` layout with placeholder packages.
- Shared `tsconfig` (strict) and `eslint-config` packages; Prettier.
- Root scripts: `dev`, `lint`, `typecheck`, `test`, `build`.
- AC: `pnpm install && pnpm lint && pnpm typecheck && pnpm test` pass on a clean clone; README explains setup.

### M0.2 Restricted-zone boundary rule **[approval]**
- ESLint rule (eslint-plugin-boundaries or custom) so nothing outside `restricted/` can import from it, and `restricted/` can import only approved packages.
- AC: a deliberate violating import fails lint in CI; a test fixture proves it.

### M0.3 Local development stack
- `tools/docker-compose.yml`: postgres-core (PostGIS), postgres-vault (separate network), redis, redpanda, s3 (SeaweedFS, ADR-0013), localstack (KMS, S3, Secrets Manager), mailpit.
- `pnpm dev:infra` starts it; health checks for each container.
- AC: one command brings the stack up; vault DB unreachable from containers outside its network (test script proves it).

### M0.4 Logger package
- `@chronos/logger` on pino: JSON logs, request IDs, OpenTelemetry trace IDs, mandatory redaction list, allow-list mode for restricted services.
- AC: unit tests prove redacted keys never appear; `console.log` banned in services by lint.

### M0.5 Config package
- `@chronos/config`: zod-validated environment config, fails fast on missing values; secrets from env locally.
- AC: service refuses to start with invalid config; tests cover it.

### M0.6 Crypto package **[approval]**
- `@chronos/crypto`: envelope encryption (AES-256-GCM) with KMS `GenerateDataKey`/`Decrypt` via AWS SDK (LocalStack locally); helpers to encrypt/decrypt JSON payloads; constant-time comparisons; no custom primitives.
- AC: round-trip tests; tampered ciphertext fails; key-shred test proves data becomes unrecoverable.

### M0.7 Contracts package
- `packages/contracts`: Buf-managed protos (start with `disclosure/v1`), GraphQL schema file, zod event schemas; codegen scripts.
- AC: `pnpm contracts:gen` produces types; Buf lint and breaking-change check run in CI.

### M0.8 NestJS service template
- Template service with health/readiness endpoints, gRPC server, OpenTelemetry, logger, config, graceful shutdown, Dockerfile (distroless, non-root).
- AC: template builds, runs locally, image passes Trivy with no high/critical findings.

### M0.9 CI pipeline
- GitHub Actions: install, lint, typecheck, unit tests, integration tests (Testcontainers), Semgrep, gitleaks, OSV-Scanner, Trivy, Checkov; caching via Turborepo.
- AC: PRs blocked on failures; pipeline under 15 minutes for a typical PR.

### M0.10 Privacy test harness
- `pnpm test:privacy`: captures logs, emitted events, notification payloads and error responses during test runs; fails if any synthetic health marker appears.
- AC: a planted leak in a test service is detected.

### M0.11 Terraform foundations **[approval]**
- Modules: organisation SCPs, VPC, EKS, Aurora (core + vault), ElastiCache, MSK, S3/CloudFront, KMS, Secrets Manager, PrivateLink; `envs/dev` wired up. State in S3 with locking.
- AC: `terraform plan` clean for dev; Checkov passes; no apply without approval.

### M0.12 Web app shell (ADR-0017)
- Next.js (App Router) member app in `apps/web`: auth guard, same-origin GraphQL path, Apollo Client, i18n scaffold, design tokens from `packages/ui`, accessibility lint (jsx-a11y), light/dark themes, security headers.
- AC: `pnpm lint`, `pnpm typecheck` and `pnpm build` pass; Playwright smoke test opens the sign-in page and proves unauthenticated routes redirect; health routes are served with `Cache-Control: no-store`.
- The Expo shell moves to M8.

---

## M1 — Identity, consent and profiles

- **M1.1 Identity service: accounts and OTP [approval]** — phone OTP with provider interface and rate limits; 18+ date-of-birth check; sessions with rotating refresh tokens. AC: OTP brute force blocked; token rotation and revocation tested.
- **M1.2 Consent records** — capture terms, privacy and separate health-processing consent with policy versions; withdrawal flow. AC: consent history queryable; health consent withdrawal triggers vault erasure request.
- **M1.3 Gateway GraphQL** — Apollo gateway with auth guard, depth/complexity limits, persisted queries, rate limiting. AC: unauthenticated access blocked except OTP mutations.
- **M1.4 Liveness verification** — Smile ID (or Onfido) integration behind an interface; store result and reference only; verified badge. AC: messaging blocked until verified; selfie retention job deletes images.
- **M1.5 Profile service** — profiles, prompts, preferences, approximate location (PostGIS), private mode. AC: other members never receive coordinates; distance rounded to at least 1 km.
- **M1.6 Photo pipeline** — signed S3 uploads, EXIF/GPS stripping, size variants, moderation status hook. AC: GPS metadata absent in stored images (test).
- **M1.7 Web onboarding** — sign-up, consent, privacy walkthrough before any health question, profile creation, photo upload. AC: Playwright E2E; axe accessibility checks and screen reader labels pass audit.
- **M1.8 Data export and account deletion** — export bundle and erasure orchestration via events. AC: erasure completes across services within SLA in integration test.
- **M1.9 Web hardening (ADR-0017)** — nonce-based CSP with `'strict-dynamic'` (no `'unsafe-inline'` scripts), `img-src` limited to the app and media CDN, quick-exit control, neutral titles, idle session timeout. AC: CSP test fails on an inline script without a nonce; Playwright proves quick exit replaces the history entry. Must be done before M2.8.

---

## M2 — Health Vault and disclosure

- **M2.1 Vault schema and migrations [approval]** — tables per spec section 3.3; DB roles with least privilege. AC: migration tests; disclosure role cannot delete audit rows.
- **M2.2 Disclosure service core [approval]** — Upsert/Get own profile with envelope encryption; condition taxonomy seeded (broad open list + free text). AC: ciphertext only in DB; round-trip tests.
- **M2.3 Access decision engine [approval]** — `canView` per spec 4.2 with full decision-table tests; audit every decision. AC: 100% branch coverage of decision logic.
- **M2.4 Grants and revocation** — GrantDisclosure, RevokeDisclosure, ListHealthViewers. AC: revocation blocks the next view immediately.
- **M2.5 mTLS and allow-list interceptor [approval]** — per-method caller allow-list. AC: disallowed caller receives PERMISSION_DENIED in integration test.
- **M2.6 Filter eligibility with k-threshold** — per spec 4.3. AC: below-threshold returns empty; viewer must share to use filters.
- **M2.7 Erasure and crypto-shred** — EraseSubject deletes key then rows. AC: test proves data unrecoverable after erasure.
- **M2.8 Web health profile UX** — add conditions, choose visibility, view who has seen my health info; screen protection on these screens (ADR-0017: blur when hidden, print placeholder, plain notice that the web cannot block screenshots). AC: Playwright E2E; health responses carry `Cache-Control: no-store`; nothing health-related reaches browser storage (test).

---

## M3 — Discovery and matching

- **M3.1 Matching service** — like, pass, match creation, unmatch, block; events emitted. AC: blocks hide both members from each other everywhere.
- **M3.2 Discovery candidate generation** — geo + age + intent filters, exclusions (seen, blocked, private mode). AC: p95 under 300 ms at seeded scale.
- **M3.3 Ranking v1** — rules-based (recency, activity, completeness, mutual preference fit). AC: deterministic tests; ranking features contain no health data.
- **M3.4 Condition-aware filtering** — integrate FilterEligibleSubjects. AC: privacy tests confirm no inference via counts.
- **M3.5 Web discovery UX** — cards with button alternatives to swipes, match moment, accessibility. AC: Playwright E2E like → match.

---

## M4 — Messaging (outline)
- M4.1 Spike: libsignal in the browser (self-built WebAssembly with audit, or chat held until native) and on React Native → ADR (ADR-0017 open question). **Done 2026-11-29: ADR-0028, vodozemac (Olm) on every platform.**
- M4.2 Key directory and envelope relay service. **Done: ADR-0029, `services/messaging`.**
- M4.3 Web chat (text, photos, voice notes with transcription). **Done 2026-12-14: ADR-0030, ADR-0032.**
- M4.4 Disclosure card flow. **Done 2026-12-01: ADR-0030 i.**
- M4.5 Report with forwarded decrypted messages. **Done 2026-12-01: ADR-0031, `services/moderation` intake, sealed evidence (HPKE), report and block from the chat.**

## M5 — Trust, safety and admin

Chat is end-to-end encrypted, so the server never reads messages. Anything that inspects chat text (scam patterns, toxicity, distress keywords) runs in the member's own browser or app; only a report sends decrypted messages to moderators (ADR-0031).

- **M5.1 Review queues and enforcement [approval]** — severity-ordered queues in `services/moderation`; outing and blackmail reports at the top with a 15-minute response target; actions (warn, suspend, ban, remove photo) with reasons; `member.sanctioned` event; reporters are told the outcome. AC: queue order and SLA timers tested; a ban hides the member everywhere (integration test); no health data in events or logs (privacy test).
- **M5.2 Staff identity and access [approval]** — OIDC sign-in for staff with phishing-resistant MFA required from the identity provider; roles (support, moderator, senior moderator, compliance, admin); just-in-time elevation with approval and expiry; every staff action audited. AC: expired elevation is refused; audit rows cannot be updated or deleted.
- **M5.3 Admin console** — `apps/admin` (Next.js, own origin and session, never shared with the member app): queues, report detail, opening sealed evidence (time-limited, logged), enforcement actions, audit views. AC: Playwright covers triage to action; health data shown only on reports that need it, with the access logged.
- **M5.4 In-chat safety checks** — on-device detection of money requests, off-platform links and crypto talk with a gentle warning; toxicity check before sending; distress keywords show support lines without telling anyone. Rules ship as data, not code. AC: unit tests for each pattern; nothing about a match leaves the device unless the member reports.
- **M5.5 Photo screening** — image classifier behind an interface, run on `photo.uploaded`; nudity, violence and fake-cure promotion go to review before showing. AC: a flagged photo is never served to other members (test).
- **M5.6 Member message filters** — members choose who can message them first and hide messages with words they pick (on device). AC: filters apply before a message is shown.
- **M5.7 Date safety** — safety tips before a first meeting, check-in timer, share-my-date with a trusted contact by SMS or email (content-free about health). AC: a missed check-in alerts the trusted contact; the message names no condition.
- **M5.8 Repeat-offender blocking [approval]** — device and phone signals so banned members can't simply sign up again, stored hashed. AC: a banned phone number cannot re-register; signals are erased with the account.

## M6 — Notifications and payments

- **M6.1 Notifications service** — `services/notifications`: device and web-push subscriptions, content-free templates ("You have a new message"), email and SMS behind provider interfaces, Kafka consumers for match, message and safety events, quiet hours. AC: privacy test proves no names, message text or health data in any payload; consumers are idempotent.
- **M6.2 Payments service [approval]** — `services/payments`: entitlements from the store's webhook (RevenueCat for native, a South African card provider for web), signature checks, `entitlement.changed` events. AC: replayed or unsigned webhooks are refused; entitlements survive a provider outage.
- **M6.3 Tier limits** — daily like limit on Free; see who liked you, advanced filters, private mode and travel mode on Plus; priority placement on Premium. Safety, reporting, verification and privacy controls stay free. AC: tests prove no safety feature checks a tier.
- **M6.4 Web plans and cancellation** — plans page, checkout handoff, one-tap cancel, regional prices. AC: Playwright covers subscribe and cancel; cancel takes one step from settings.

## M7 — Beta hardening

- **M7.1 Delivery pipeline [approval]** — image builds to ECR from main (signed with cosign, SBOM attached), Helm charts per service in `infra/k8s`, Argo CD apps per environment, External Secrets, Istio ambient policies mirroring the gRPC allow-lists (ADR-0004). AC: dev syncs from Git; an unsigned image is refused by admission policy.
- **M7.2 Threat models** — STRIDE per epic in `docs/threat-models/`. AC: one per milestone, each with owners for open risks.
- **M7.3 Load tests** — k6 scripts in `tools/load` for feed, like and messaging at 10× expected peak. AC: p95 under 300 ms in dev at the agreed scale.
- **M7.4 Observability and SLOs** — dashboards and error-budget alerts for the SLOs in spec section 11. AC: an injected failure pages within 5 minutes.
- **M7.5 Restore drill** — scripted vault restore with ledger replay (`docs/runbooks/vault-restore.md`). AC: drill run and recorded.
- **M7.6 ZAP baseline** — OWASP ZAP baseline scan of the web app in CI. AC: no high findings.
- **M7.7 Private beta** — external penetration test, legal review sign-off, invite-only beta. These need people outside the team.

## M8 — Native mobile app (ADR-0017)

- **M8.1 Expo shell** — `apps/mobile` with Expo Router, TanStack Query and tokens from `packages/ui`; sign-in and onboarding.
- **M8.2 Device security** — SecureStore for tokens and chat keys, app lock (PIN or biometrics), quick exit, alternate neutral icons.
- **M8.3 Screen protection** — `FLAG_SECURE` on Android and app-switcher blur on iOS for health screens.
- **M8.4 Native chat** — vodozemac binding on iOS and Android (ADR-0028), photos and voice notes.
- **M8.5 Push** — FCM and APNs through `services/notifications`, generic text only.
- **M8.6 Maestro E2E and EAS Build** — the web journeys on both platforms; store builds.
