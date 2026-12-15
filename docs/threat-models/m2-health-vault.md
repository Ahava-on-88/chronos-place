# M2 threat model: Health Vault and disclosure

**Scope:** `restricted/disclosure-service`, `restricted/vault-db`, the vault KMS keys, the erasure ledger, the web health profile screens.
**Assets:** health profiles (conditions, status, free text, note), visibility settings, grants, filter preferences, the access log, per-subject data keys.
**Boundaries crossed:** core to restricted zone (gRPC over PrivateLink and mTLS), disclosure service to KMS, the browser showing health screens.

## Threats and controls

| STRIDE | Threat | Controls in place |
| --- | --- | --- |
| Spoofing | A core service pretending to be another to read health data | mTLS identities and a per-method caller allow-list; a disallowed caller gets `PERMISSION_DENIED` (M2.5, ADR-0004) |
| Spoofing | A member viewing as someone else | The viewer id comes from the gateway's verified token; the vault never trusts a client-sent viewer |
| Tampering | Editing or deleting audit rows | The disclosure role cannot delete audit rows; the log is locked by migration (M2.1, `pnpm db:migrate:vault`) |
| Tampering | Swapping ciphertext between members | AES-256-GCM with additional data binding subject and field (spec 4.4) |
| Repudiation | "I never looked at their health profile" | Every read, allowed or denied, is written to `health_access_log` with accessor, purpose and time (rule 9, spec 4.2) |
| Information disclosure | Plaintext health data in the database or backups | Envelope encryption per subject; plaintext keys only in memory for at most 60 s (spec 4.4) |
| Information disclosure | Health data leaking through logs, events, errors, URLs or caches | Code outside `restricted/` cannot import health types (ESLint boundary rule, ADR-0012); privacy test suite; allow-listed logging in restricted services (spec 11) |
| Information disclosure | Learning someone's status from the reason for a refusal | Callers learn only `allowed`; "no profile" and "hidden" answer the same (spec 4.2) |
| Information disclosure | Inferring a condition from filter counts | k = 20 threshold; below it the answer is empty; a viewer must share to filter (spec 4.3, M2.6) |
| Information disclosure | A share outliving the relationship | Grants need a live match; unmatch or block ends the share at once; views carry a 5-minute lease (spec 4.2, ADR-0009) |
| Information disclosure | Data recovered from an old backup after erasure | Erasure ledger outside backups; the keyring refuses erased subjects; restores replay the ledger before traffic (ADR-0014, runbook `vault-restore.md`) |
| Information disclosure | Health screens seen or cached on the device | Blur when hidden, print placeholder, `Cache-Control: no-store`, nothing in browser storage (M2.8, ADR-0017) |
| Denial of service | Matching or identity down makes the vault guess | Fail closed: views are denied when relationships or identity cannot be checked (spec 4.2) |
| Elevation of privilege | Staff reading health data at will | Moderation reads need an open report, a staff role and a time box; denied until M5 can prove the report (spec 4.2) |
| Elevation of privilege | Another AWS role using the vault key | Key policy limited to the disclosure-service role; CMK in a CloudHSM key store (spec 4.4) |

## Open risks

| Risk | Why it is open | Owner |
| --- | --- | --- |
| A compromised discovery service probing members through `FilterEligibleSubjects` | Allow-listed and mTLS, but unusual call patterns are not yet detected (spec 4.3) | Platform lead |
| Moderator access to health data | Waits on the M5 console and staff identity provider | Trust and safety lead |
| The web cannot block screenshots | Members are told plainly; native screen protection comes in M8.3 | Product owner |
| CloudHSM custom key store cost and set-up | Needs the production account and its monthly cost agreed | Platform lead |
