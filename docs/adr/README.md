# Architecture Decision Records

Status values: Proposed, Accepted, Superseded. Decisions below were taken by the lead engineer on 2026-10-01 under delegation from the product owner. Items marked **needs external input** cannot be closed by engineering alone.

| ADR | Decision | Status |
| --- | --- | --- |
| 0001 | Stack baseline and what we deliberately do not build at GA | Accepted |
| 0002 | Restricted-zone boundary and the contracts exception | Accepted |
| 0003 | End-to-end encrypted messaging (libsignal) | Accepted; protocol and library superseded by 0028 |
| 0004 | Service mesh: Istio ambient | Accepted |
| 0005 | Observability, analytics and error tracking, all self-hosted | Accepted |
| 0006 | OTP and SMS provider behind an interface | Accepted (commercial terms need validation) |
| 0007 | Ranking and search: rules-based, Postgres/PostGIS and Redis, no OpenSearch at GA | Accepted |
| 0008 | Feature flags: OpenFeature with self-hosted Unleash | Accepted |
| 0009 | Health views are never cached; revocation is pushed | Accepted |
| 0010 | Spec and PRD conflicts resolved | Accepted |
| 0011 | Cloud provider stays AWS; Cloudflare only as optional edge | Accepted (proxy question needs counsel) |
| 0012 | Restricted-zone boundary enforced by a custom ESLint rule | Accepted |
| 0013 | SeaweedFS replaces MinIO for local object storage | Accepted |
| 0014 | Erasure ledger so restored backups cannot resurrect erased data | Accepted |
| 0015 | Contracts toolchain (Buf, ts-proto) and Disclosure API design | Accepted |
| 0016 | Service template, telemetry and container image | Accepted |
| 0017 | Web-first member app; native app deferred | Accepted (E2EE on web needs external input) |
| 0018 | Identity: accounts, phone OTP and sessions | Accepted (counsel approved minors' lookup hash, 2026-11-20) |
| 0019 | Kafka client for Node.js services | Accepted (hosting decided later) |
| 0020 | Consent records | Accepted |
| 0021 | GraphQL gateway | Accepted |
| 0022 | Liveness verification with Smile ID, browser never contacts the vendor | Accepted (vendor terms and consent text need counsel) |
| 0023 | Profile service: blurred location, catalogue prompts and interests, private mode free | Accepted |
| 0024 | Photo pipeline: quarantine uploads, re-encode with sharp, private storage, moderation hook | Accepted |
| 0025 | Account deletion (fresh code, no undo, services confirm, identity tombstone) and instant JSON export | Accepted (health export, decision g, proposed for M2) |
| 0026 | Discovery candidates: no new copy of member data, both-way age and gender fit, no location means no feed, matching enforces private mode | Accepted |
| 0027 | Ranking v1: five signals with balanced weights, photos count lightly, activity for ordering only | Accepted |
| 0028 | Chat encryption with vodozemac (Olm) on every platform, own thin binding, version 0.11.2 or later | Accepted (review before launch) |
| 0029 | Messaging service: key directory and envelope relay, matched and unblocked only, content-free WebSocket nudge, 30 sends a minute | Accepted (core-restore erasure open) |
| 0030 | Web chat: per-member encrypted history, only Sign out deletes it, trust on first use with a notice, neutral tab title | Accepted |
| 0031 | Reports from a chat: evidence sealed on the device to a moderation key (HPKE), intake service, severity from category, report and block | Accepted (retention open with counsel) |
| 0032 | Chat photos and voice notes: encrypted in the browser with a key per file, metadata removed from photos, ciphertext-only storage, deleted with the match or after 30 days | Accepted |
| 0033 | Redis sign-in with AWS IAM: no password, a connect policy per service role, one shared client that signs short-lived tokens | Accepted |
| 0034 | Date safety: a trusted contact who agrees first, at most 5 invitations a day, emails from "Safety check-in" that never name the app, Mailpit until a provider is chosen | Accepted |
