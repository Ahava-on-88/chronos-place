# @chronos/notifications

Content-free push notifications (TASKS M6.1, spec 2 and 9).

- **Templates only:** every push is one of the fixed texts in `src/templates.ts` ("You have a new match", "You have a new message"), titled "Chronos". Templates take no parameters, so no name, message text or health detail can reach a lock screen (CLAUDE.md rule 3).
- **Events in:** `match.created` pushes both members once (deduped on `eventId`); `account.erasure_requested` deletes the member's subscriptions and confirms through the outbox.
- **Subscriptions:** Web Push endpoints and keys in the `notifications` schema. The endpoint is a capability URL and is never logged.
- **Sender:** `PUSH_PROVIDER=recording` keeps pushes in memory and sends nothing (development and tests). A real Web Push sender with VAPID keys, the gateway API to register a browser and the service worker come next, with their own ADR.

## Tests

```sh
pnpm --filter @chronos/notifications test               # unit
pnpm --filter @chronos/notifications test:integration   # Testcontainers Postgres, or TEST_POSTGRES_URL
pnpm --filter @chronos/notifications test:privacy       # only approved texts; planted health text never leaks
```
