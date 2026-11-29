# ADR-0029: Messaging service: key directory and encrypted envelope relay

Status: Accepted (2026-11-29, product owner approved the M4.2 plan and decisions g and h).

## Context
- **TASKS M4.2:** key directory and envelope relay service.
- **ADR-0028** chose Olm through vodozemac on every platform. **ADR-0003** still sets the server's role: public keys and ciphertext only, envelopes kept until delivered and for 30 days at most, one device per account at GA.
- **ADR-0022** promised that messaging needs a passed selfie check. **ADR-0025** has every service delete its data on erasure and confirm.
- **Matching** already offers `GetRelationship` (blocked either way, active match id) for this service, and publishes `match.ended` and `block.created`.

## Decisions
- **a. A new `services/messaging`** (NestJS, from the service template), with its own `messaging` schema in the core database. Tables:
  - `devices`: account id (one row per account at GA), device id, Curve25519 identity key, Ed25519 signing key, created at;
  - `fallback_keys`: one per device (key id, public key, signature), replaced when a new one is published;
  - `one_time_keys`: device, key id, public key, signature. Deleted as each is handed out. At most 100 per device;
  - `envelopes`:
    - a random UUID id; pages are ordered by (sent at, id);
    - sender account and device, recipient account and device, match id;
    - kind (pre-key or message), ciphertext (at most 64 KiB), and the client's message id for idempotency;
    - sent at, and expires at (sent at plus 30 days).
- **b. Keys.** The service checks that keys are well formed (unpadded base64 of the right length) but not their signatures. Clients verify signatures when they claim a bundle.
  - Each device signs every one-time and fallback key over the text `chronos-<one-time|fallback>-key/1|<key id>|<public key>` (UTF-8), defined in `@chronos/contracts/chat`. A server that swapped a key would therefore be caught.
  - Claiming a bundle hands out one one-time key and deletes it in the same transaction (`DELETE … RETURNING` with `SKIP LOCKED`), so no key is given out twice. When the pool is empty the fallback key is used.
- **c. One device per account, replaced on a new identity key.**
  - Publishing a different identity key (a new browser, or after signing out, which deletes the browser's keys under ADR-0028 c) replaces the device.
  - Its keys and the envelopes waiting for it are deleted, since nothing can decrypt them any more.
  - The response says `replaced`, so the app can tell the member. Matches see the new identity key the next time they claim keys; warning them is M4.3.
- **d. Who may talk to whom.** Every claim, send and list calls matching's `GetRelationship`. Keys or envelopes move only between two members with an active match and no block either way.
  - If matching is unreachable, the answer is "not allowed" (`UNAVAILABLE`), never "allowed".
  - Listing skips envelopes from a member the viewer can no longer hear from, even before the event below has been processed.
  - The gateway also refuses every chat field until the selfie check has passed (`VERIFIED_FIELDS`).
- **e. Delivery and deletion.**
  - The recipient's app lists its envelopes, decrypts them, then acks. An ack deletes the envelopes.
  - An hourly job deletes envelopes past their expiry, delivered or not.
  - Sending the same client message id twice returns the first envelope.
- **f. Events consumed.**
  - `match.ended`: delete the undelivered envelopes in that match.
  - `block.created`: delete the undelivered envelopes between the two members (approved, decision h).
  - `account.erasure_requested`: delete the member's device, keys and envelopes (both sent and received), then publish `account.erasure_confirmed` with service `messaging`.

  No events are published about messages.
- **g. Live delivery nudge.**
  - On each stored envelope, the service publishes `{ accountId }` (the recipient only) to the Redis channel `chronos:chat:waiting:v1`.
  - Every gateway replica subscribes, and sends `chatWaiting: true` to that member's open GraphQL WebSockets (`/graphql/ws`, the `graphql-ws` protocol). The payload carries no sender, match, count or content.
  - The WebSocket is authenticated with the same session cookie as HTTP, and is checked for the selfie check and account status when it connects and again on each event.
- **h. Send rate (approved).** The gateway allows 30 sends per member per minute, counted in Redis. Over the limit, it returns `RATE_LIMITED` with "You're sending messages very quickly. Please wait a moment."
- **i. Nothing about messages leaves the relay.**
  - Ciphertext, keys and client message ids are never logged, traced or put in metrics labels or errors.
  - Metrics count operations without account, match or device labels.
  - Privacy tests check logs, events, errors and the nudge payload.

## Consequences
- **The server sees who messages whom, and when.** Signal's "sealed sender" hides the sender from the server; we don't at GA. The match id ties an envelope to a pair, and this metadata sits in the core database for up to 30 days. Revisit before multi-device.
- **Messages on the device only.**
  - With one device and no key backup, chat history lives only in the browser that received it.
  - Signing out, clearing site data or moving to another browser loses the history, and loses messages still waiting for the old device.
  - Key backup (an encrypted copy the member can restore) is a later decision, and member-facing wording for this is part of M4.3.
- **A new dependency:** `graphql-ws` (and `ws`) in the gateway, approved with the M4.2 plan.
- **The core database holds ciphertext** for up to 30 days. It is unreadable without device keys, but it is in backups. ADR-0014's ledger covers only the Health Vault. As for profile and matching data today, nothing yet re-applies erasures after a core-database restore, so a restored backup could bring back an erased member's keys and envelopes. Core backup retention and a core restore replay are an open item (**needs a decision before launch**).
