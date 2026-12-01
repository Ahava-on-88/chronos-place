# Messaging service

The chat key directory and encrypted envelope relay (TASKS M4.2, [ADR-0028](../../docs/adr/0028-chat-encryption-vodozemac.md), [ADR-0029](../../docs/adr/0029-messaging-key-directory-and-relay.md)). It never sees what members write.

- **What it holds:**
  - each member's chat device (one at GA) and its public Olm keys: identity, a signed fallback key and up to 100 signed one-time keys;
  - encrypted envelopes until they are acknowledged, and 30 days at most.

  All in the `messaging` schema of the core database.

- **Who may talk:** every claim, send and list asks matching's `GetRelationship`. Keys and envelopes move only within an active match with no block either way.
  - If matching can't answer, the request is refused (`UNAVAILABLE`), never allowed.
  - Listing also deletes, and leaves out, envelopes from anyone the member can no longer hear from.
- **Devices:**
  - Publishing a different identity key replaces the device. Its keys, and envelopes still waiting for it, are deleted.
  - A one-time key is handed out once (deleted in the same statement); when none are left, the fallback key is given instead.
  - Signatures are checked by the apps, not here.
- **Deletion:**
  - on ack;
  - on `match.ended` (that match's envelopes);
  - on `block.created` (the pair's envelopes, both ways);
  - on `account.erasure_requested` (device, keys, and envelopes sent or received, then `account.erasure_confirmed`);
  - by an hourly job for anything past 30 days.
- **Nudges:** each stored envelope publishes `{ accountId }` (the recipient only) to Redis `chronos:chat:waiting:v1`. Gateways turn it into a content-free `chatWaiting` on the member's WebSocket.
- **Never logged:** ciphertext, keys and client message ids. Logs carry counts only, and errors are fixed sentences that never say whether someone blocked you.

## Configuration

| Variable                | Default           | Notes                                                                 |
| ----------------------- | ----------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`          | (required)        | Core database (`messaging` schema).                                   |
| `MATCHING_GRPC_ADDRESS` | `127.0.0.1:50056` | `GetRelationship`.                                                    |
| `REDIS_URL`             | (unset)           | Nudges. Unset: no live nudges; apps see messages on their next fetch. |
| `KAFKA_BROKERS`         | (unset)           | Events in, erasure confirmation out (outbox).                         |

gRPC listens on `GRPC_PORT` (locally 50058); only the gateway may call it.

## Tests

```
pnpm --filter @chronos/messaging test               # unit, with fakes
pnpm --filter @chronos/messaging test:integration   # real Postgres (TEST_POSTGRES_URL or Testcontainers)
pnpm --filter @chronos/messaging test:privacy       # nothing members write reaches logs, events, errors or nudges
```
