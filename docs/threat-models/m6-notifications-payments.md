# M6 threat model: notifications and payments

**Scope:** `services/notifications` (content-free push, PR 147), `services/payments` (RevenueCat webhook and entitlements, PRs 148 and 149), the gateway's plan check and Free like limit (PR 150), and the parts still to build: Web Push delivery, email and SMS senders, web checkout and cancellation (M6.4).
**Assets:** push subscriptions (capability URLs), entitlements, the webhook secret, daily like counters.
**Boundaries crossed:** RevenueCat to the payments webhook (internet), notifications to push services, gateway to payments over gRPC, Kafka between services.

## Threats and controls

| STRIDE | Threat | Controls in place or planned |
| --- | --- | --- |
| Spoofing | A forged webhook granting a paid plan | `Authorization: Bearer` secret compared in constant time; anything else gets 401 (PR 148) |
| Spoofing | A webhook for an anonymous or another member's id | Only UUID app user ids are accepted, and they must be account ids (PR 148) |
| Tampering | Replayed or out-of-order webhooks | Each event id is handled once; an event older than the stored one is ignored (PR 148) |
| Tampering | A member reading another member's plan | `GetEntitlement` is allow-listed to the gateway, which passes the token's own account id (PR 149) |
| Repudiation | Disputes over charges | The store (RevenueCat or the web provider) holds the payment record; payments keeps the event id and time |
| Information disclosure | A push or email naming a person, a message or a condition | Fixed templates with no parameters; a privacy test plants health text and proves it never appears (PR 147) |
| Information disclosure | Push endpoints leaking | Endpoints are capability URLs, never logged, deleted on erasure (PR 147) |
| Information disclosure | Subscriber attributes from RevenueCat reaching logs | Only the event id, type, account, entitlement ids, expiry, time and environment are read; a privacy test covers it (PR 148) |
| Information disclosure | Plan tier revealing health status | Safety, reporting, verification and privacy controls never check a tier; a test proves it (PR 150) |
| Denial of service | Payments down blocks members | The gateway falls back to Free and caches plans for 60 s; only the like limit depends on the plan (PR 150) |
| Denial of service | Notification floods | Pushes are deduped on event id; quiet hours are planned with the real sender |
| Elevation of privilege | Free members bypassing the like limit | The counter is kept in Redis by the gateway, keyed by account and day; the client is never trusted (PR 150) |

## Open risks

| Risk | Why it is open | Owner |
| --- | --- | --- |
| The notification title "Chronos" on a lock screen could tell someone what app the member uses | A neutral title or none is a product decision | Product owner |
| Web Push sender and VAPID keys not built | Needs the `web-push` dependency, which needs an ADR | Platform lead |
| Web payment provider not chosen | RevenueCat Web Billing, Paystack or PayFast; each changes the webhook checks | Product owner |
| Email and SMS providers not chosen | Templates are ready; senders are behind interfaces | Product owner |
| RevenueCat keeps a subscriber record after erasure | Deleting it needs a RevenueCat API key and a decision on timing | Compliance lead |
