# Moderation service

Report intake (TASKS M4.5, [ADR-0031](../../docs/adr/0031-reports-with-sealed-evidence.md)), and review queues and enforcement (TASKS M5.1).

- **`SubmitReport`** (only the gateway may call it) stores:
  - the report: reporter, subject, match, category, **severity from the category** (critical: threat to out someone, under 18; high: harassment, scam; medium: fake; low: other), and status;
  - the **sealed evidence**: the chosen messages and note, sealed on the reporter's device to the moderation key. This service can't open it.
- **`report.created`** is published with `{reportId, subjectId, severity}` and never the category.
- A repeated report id from the same reporter returns the first report. Someone else's id is refused.
- **Erasure:** the reporter is unlinked from reports they made, and `account.erasure_confirmed` is published. Reports about an erased member stay as safety records; **how long is open with counsel**.
- **Never logged:** evidence, its size, the note (which never reaches the server anyway), and the category.

## Review and enforcement (M5.1)

Called by the admin console (`apps/admin`, M5.3) with the staff member's identity as it verified it (M5.2).

- **`ListQueue`**: open reports, most severe first, then oldest, with a due time and an overdue flag. Response targets:

  | Severity | Categories                      | Respond within       |
  | -------- | ------------------------------- | -------------------- |
  | critical | threat to out someone, under 18 | 15 minutes (backlog) |
  | high     | harassment, scam                | 4 hours (approved)   |
  | medium   | fake                            | 24 hours (approved)  |
  | low      | other                           | 72 hours (approved)  |

- **`ClaimReport`**: one reviewer at a time. Claiming your own again is harmless; someone else's is refused.
- **`ResolveReport`**: only the reviewer. An action (no action, warn, suspend for 1 to 365 days, ban, remove photo) and a **reason code**. There is no free text: a note a moderator types could name a condition, and health data stays in `restricted/`.
  - Each decision is a row in `moderation.actions`, which a trigger keeps append-only (no update, delete or truncate).
  - Events, in the same transaction: `member.sanctioned` (warn, suspend, ban) or `photo.removed`, and `report.resolved` for the reporter (`action_taken` or `no_action`). Never the category or the reason.
- **Not yet:** the services that act on `member.sanctioned` and `photo.removed` (hiding a banned member everywhere), the reporter's notification, releasing a claim a moderator left, and roles (M5.2).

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
