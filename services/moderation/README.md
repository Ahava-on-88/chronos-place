# Moderation service

Report intake (TASKS M4.5, [ADR-0031](../../docs/adr/0031-reports-with-sealed-evidence.md)). Queues, review and enforcement come in M5.

- **`SubmitReport`** (only the gateway may call it) stores:
  - the report: reporter, subject, match, category, **severity from the category** (critical: threat to out someone, under 18; high: harassment, scam; medium: fake; low: other), and status;
  - the **sealed evidence**: the chosen messages and note, sealed on the reporter's device to the moderation key. This service can't open it.
- **`report.created`** is published with `{reportId, subjectId, severity}` and never the category.
- A repeated report id from the same reporter returns the first report. Someone else's id is refused.
- **Erasure:** the reporter is unlinked from reports they made, and `account.erasure_confirmed` is published. Reports about an erased member stay as safety records; **how long is open with counsel**.
- **Never logged:** evidence, its size, the note (which never reaches the server anyway), and the category.

## Configuration

| Variable        | Default    | Notes                                               |
| --------------- | ---------- | --------------------------------------------------- |
| `DATABASE_URL`  | (required) | Core database (`moderation` schema).                |
| `KAFKA_BROKERS` | (unset)    | Events out through the outbox; erasure requests in. |

gRPC listens on `GRPC_PORT` (locally 50059).

## Tests

```
pnpm --filter @chronos/moderation test               # unit, allow-list, start-up
pnpm --filter @chronos/moderation test:integration   # real Postgres (TEST_POSTGRES_URL or Testcontainers)
pnpm --filter @chronos/moderation test:privacy       # evidence and category never leave in logs, events or errors
```
