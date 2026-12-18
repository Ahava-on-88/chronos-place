# M5 threat model: trust, safety and admin

**Scope:** `services/moderation` (report intake with sealed evidence, built), in-chat safety checks and hidden words on the device (M5.4 and M5.6, PRs 151 and 152), and the parts still to build: review queues and enforcement, image and text classifiers, the admin and compliance console, date safety, repeat-offender blocking.
**Assets:** reports and sealed evidence, the moderation private key, enforcement actions, staff accounts, the hidden-words list (device only).
**Boundaries crossed:** browser to gateway (reports), gateway to moderation and matching, staff browser to the admin console, console to the Disclosure Service for moderation reads, classifier provider.

## Threats and controls

| STRIDE | Threat | Controls in place or planned |
| --- | --- | --- |
| Spoofing | Staff account takeover | OIDC SSO with phishing-resistant MFA; the console never shares an app, session or origin with the member app (spec 8, CLAUDE.md). Planned |
| Spoofing | Reports filed in someone else's name | Reporter id from the verified token; only the gateway may call `SubmitReport` (ADR-0031 e) |
| Tampering | Fabricated or altered evidence | Bundles sealed with HPKE to the moderation key, bound to the report id as additional data (ADR-0031 a) |
| Repudiation | A moderator denies an action or a health read | Every admin action audited; moderation vault reads logged as `staff:<id>` with purpose (spec 4.2, spec 8). Planned with the console |
| Information disclosure | Report notes and messages revealing health status | The note is inside the sealed bundle; servers store ciphertext only; `report.created` carries no category (ADR-0031 a, e) |
| Information disclosure | Moderators browsing health profiles | Reads need an open report, a staff role and a time box; denied until the console can prove the report (spec 4.2) |
| Information disclosure | Safety checks or hidden words sending chat text to a server | Both run in the browser only; Playwright tests prove nothing reaches the server (PRs 151 and 152) |
| Information disclosure | A check-in message naming a condition | Date-safety messages must be content-free about health (M5.7 acceptance criteria). Planned |
| Denial of service | Mass false reports against a member | 10 reports an hour per member; severity comes from category, and review decides (ADR-0031 c, f) |
| Denial of service | An attacker escaping a report by unmatching first | Reports stay possible after a match ends, with no time limit (ADR-0031 i) |
| Elevation of privilege | Moderators gaining standing access | Just-in-time elevation with approval and expiry (spec 8). Planned |
| Elevation of privilege | The moderation private key in the repo or on a laptop | Generated outside the repo, held in the key store, opened only by the console (ADR-0031 b) |

## Open risks

| Risk | Why it is open | Owner |
| --- | --- | --- |
| Review queues, enforcement and the console are not built | M5.1 and the console need the staff identity provider chosen | Trust and safety lead |
| Image and text classifiers | The provider is not chosen; images must not leave the region without an agreement | Trust and safety lead |
| Report and evidence retention | Open with counsel (ADR-0031 g) | Compliance lead |
| Banned members signing up again | Repeat-offender signals are M5.8 [approval] | Trust and safety lead |
| Support line numbers in the distress panel | Need checking before launch (PR 151) | Product owner |
