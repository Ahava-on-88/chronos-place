# @chronos/payments

Plans and entitlements from RevenueCat webhooks (TASKS M6.2, spec 2).

- **Webhook:** `POST /webhooks/revenuecat`. RevenueCat sends `Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>`; anything else gets 401. Only the event id, type, account, entitlement ids, expiry, timestamp and environment are read. Subscriber attributes, prices and store ids are dropped at the edge and never stored or logged.
- **Account:** RevenueCat's app user id must be the member's account id (a UUID). Anonymous ids are ignored.
- **Plans:** RevenueCat entitlements named `plus` and `premium`. Purchases, renewals, cancellations and billing issues keep the plan until its end date; `EXPIRATION` drops to Free. A paid plan past its end date reads as Free even before the expiration webhook arrives.
- **Ordering:** each event id is handled once, and an event older than the one a member's row reflects is ignored.
- **Events:** `entitlement.changed` (account id and plan only) when the plan in force changes; `account.erasure_confirmed` after `account.erasure_requested` deletes the row.
- **gRPC:** `GetEntitlement` (caller: gateway) returns the plan in force now. Listens on `GRPC_PORT` (locally 50061).
- **Not yet:** web checkout (M6.4, provider to be chosen), `TRANSFER` events and deleting the subscriber at RevenueCat on erasure (both need RevenueCat's REST API).

Only `/webhooks/revenuecat` should be exposed outside the cluster; the probes stay internal.

## Tests

```sh
pnpm --filter @chronos/payments test               # unit
pnpm --filter @chronos/payments test:integration   # Testcontainers Postgres, or TEST_POSTGRES_URL
pnpm --filter @chronos/payments test:privacy       # subscriber attributes never leak
```
