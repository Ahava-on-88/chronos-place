# M1 threat model: identity, consent and profiles

**Scope:** identity (accounts, OTP, sessions, consent, liveness), the GraphQL gateway, profile and photos, the web onboarding, data export and account deletion.
**Assets:** phone numbers (Confidential, sealed per account), sessions, consent history, date-of-birth outcome, liveness result, profiles, photos, approximate location.
**Boundaries crossed:** internet to gateway, gateway to identity and profile, identity to the SMS and liveness providers, browser storage.

## Threats and controls

| STRIDE | Threat | Controls in place |
| --- | --- | --- |
| Spoofing | Guessing an OTP to take over a number | 6-digit codes, 5 tries per code, 10 failures in 24 h lock the number for 1 h, per-number, per-IP and per-device limits; codes stored as HMAC only (ADR-0018, `services/identity/src/otp/limits.ts`) |
| Spoofing | Stolen refresh token | Single-use, device-bound refresh tokens; reuse revokes the whole session; tokens only in `httpOnly`, `Secure`, `SameSite=Strict` cookies (ADR-0018) |
| Spoofing | Fake profiles and catfishing | Liveness check before messaging; only the result and a reference are kept (ADR-0022) |
| Tampering | Changing another member's profile or photos | Gateway takes the account id from the verified token, never from input; zod validation at every edge |
| Tampering | Under-18 member retrying with a new date | Date of birth set once; an under-18 date makes the account ineligible for good and blocks the number by keyed hash (ADR-0018) |
| Repudiation | Member disputes giving health-processing consent | Consent records with policy versions and history (ADR-0020) |
| Information disclosure | Phone number leak from the database | Sealed under a per-account data key; lookups by keyed hash; logs show at most the last 2 digits (ADR-0006, ADR-0018) |
| Information disclosure | Exact location revealed | Coordinates never returned; distance rounded to at least 1 km (rule 8, ADR-0023) |
| Information disclosure | GPS or camera data in photos | Photos re-encoded with metadata stripped (`services/profile/src/photos/process.ts`, ADR-0024) |
| Information disclosure | Someone at the member's shoulder or on a shared device | Neutral titles, quick exit, 15-minute idle sign-out, nonce-based CSP (ADR-0017, M1.9) |
| Information disclosure | "Does this number have an account?" probing | Generic errors on every identity call (ADR-0018) |
| Denial of service | SMS pumping (toll fraud) through OTP requests | Per-number, per-IP and per-device limits count refused requests too |
| Denial of service | Expensive GraphQL queries | Depth 10, complexity 1000, query and variable size caps, approved operations only (ADR-0021, `services/gateway/src/limits/query-limits.ts`) |
| Elevation of privilege | Calling a core service directly | mTLS with per-method allow-lists; services are not reachable from the edge (M2.5, ADR-0004) |
| Elevation of privilege | Data left after deletion | Erasure crypto-shreds the account key and fans out through events (ADR-0025) |

## Open risks

| Risk | Why it is open | Owner |
| --- | --- | --- |
| SIM swap gives an attacker the member's number | OTP alone cannot tell. Passkeys are the planned follow-up (spec 8) | Identity lead |
| SMS provider not chosen | Delivery, sender ID and fraud controls depend on it (ADR-0006) | Product owner |
| WAF and bot rules not written | They need the domain and CloudFront in place (spec 12) | Platform lead |
| Liveness provider sees the selfie | Covered by contract and data-processing terms, not by code | Compliance lead |
