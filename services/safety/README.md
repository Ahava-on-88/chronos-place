# @chronos/safety

Date safety (TASKS M5.7, [ADR-0034](../../docs/adr/0034-date-safety-trusted-contacts.md)): a trusted contact who hears from us if a member misses a check-in after meeting someone. Nothing here is about health.

- **Trusted contact:** one per member. `SetTrustedContact` saves the contact's name and address and the name they know the member by, then emails them a link to agree. Alerts go only to a contact who agreed. A new contact replaces the old one and starts unconfirmed.
- **The link:** `WEB_BASE_URL/safety/confirm#<token>`. The token is 32 random bytes in the URL fragment, so it never reaches a server log; only its SHA-256 is stored. It works once and for 7 days.
- **Limit:** 5 invitations per member in 24 hours (`RESOURCE_EXHAUSTED`), because each one emails an address the member typed.
- **Emails:** from "Safety check-in", subjects start with "Safety check-in:", and they never name the app or a condition (decision 2026-12-18). `test/messages.test.ts` checks the wording.
- **Privacy:** the contact's name and address and the member's name are never logged or put in events. The API returns only a hint of the address (`t***@example.com`).
- **Events:** `account.erasure_confirmed` after `account.erasure_requested` deletes the member's contact and invitation times.
- **gRPC:** `GetSafety`, `SetTrustedContact`, `ConfirmTrustedContact`, `RemoveTrustedContact`; the only caller is the gateway. Listens on `GRPC_PORT` (locally 50062).
- **Not yet:** check-ins and missed check-in alerts (next step), a real email provider and SMS (each with its own ADR).

## Configuration

| Variable         | Default                 | Purpose                                                                                                       |
| ---------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`   | (required)              | Core database; tables live in the `safety` schema.                                                            |
| `KAFKA_BROKERS`  | unset                   | Erasure in, the confirmation out. Unset: erasure events aren't consumed and confirmations wait in the outbox. |
| `EMAIL_PROVIDER` | `mailpit`               | `mailpit` (local test inbox) or `recording` (tests). Outside development the service refuses to start.        |
| `MAILPIT_URL`    | `http://127.0.0.1:8025` | Mailpit's HTTP API (`tools/docker-compose.yml`).                                                              |
| `WEB_BASE_URL`   | `http://localhost:3000` | The member web app, for the link a contact opens to agree.                                                    |

## Tests

```sh
pnpm --filter @chronos/safety test               # unit
pnpm --filter @chronos/safety test:integration   # Testcontainers Postgres, or TEST_POSTGRES_URL
pnpm --filter @chronos/safety test:privacy       # contact details never reach logs or events
```
