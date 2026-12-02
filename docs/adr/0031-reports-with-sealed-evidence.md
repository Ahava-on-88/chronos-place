# ADR-0031: Reports from a chat, with sealed evidence

Status: Accepted (2026-12-01; the product owner approved the plan, the severities, "Report and block" and the wording. Retention of reports is open with counsel.)

## Context
- **ADR-0003:** reporting lets the reporter's app decrypt chosen messages locally and send them to moderation, encrypted to a moderation public key. Only those messages are ever readable by staff.
- **Spec 3.2** has a `reports` table whose `evidence` holds references only, with forwarded messages stored encrypted.
- **TASKS M4.5:** report with forwarded decrypted messages.
- The moderation queues and the admin console are M5. This decision covers intake.

## Decisions
- **a. One sealed evidence bundle per report.**
  - The reporter's browser builds `{v:1, note?, messages:[{from, body, sentAt}] (at most 20)}`. The note is in the bundle because members may write about health in it.
  - It seals the bundle to the moderation public key with **HPKE** (RFC 9180, base mode): X25519-HKDF-SHA256, HKDF-SHA256 and ChaCha20-Poly1305, with the info string `chronos-report-evidence/1`.
  - Sealing uses vodozemac's `HpkeSenderChannel`, through `packages/chat-crypto` (ADR-0028), so no crypto of ours is added. The report id is the additional authenticated data, which ties each bundle to its report.
  - Servers store and pass on ciphertext only: no plaintext, no message count in logs.
- **b. The moderation key.**
  - An X25519 key pair is made once by `cargo run --bin moderation-keygen`. It prints the public key and writes the private key to a file the operator chooses; it **never goes in the repo** (rule 11).
  - The public key and its key id are config (`MODERATION_PUBLIC_KEY`, `MODERATION_KEY_ID`), served to apps by `moderationKey`.
  - The private key is held in the key store (Secrets Manager or KMS, once hosting is decided). Only the M5 console opens bundles, with staff just-in-time access and an audit record.
  - vodozemac's HPKE recipient can't be restored from a stored key, so opening uses the `hpke` crate that vodozemac itself uses. HPKE is a standard, and the crate's tests open what vodozemac seals.
  - Bundles carry the key id, so the key can be changed.
- **c. Severity from category** (approved):
  - critical: `OUTING_THREAT`, `UNDERAGE`;
  - high: `HARASSMENT`, `SCAM`;
  - medium: `FAKE`;
  - low: `OTHER`.
- **d. Report and block.** A tick box, on by default, blocks through matching in the same step.
- **e. `services/moderation`** (intake only for now) has a `moderation` schema: reports (id, reporter, subject, match, category, severity, status, created at), evidence (report id, key id, ciphertext), and outbox.
  - It publishes `report.created` (`{reportId, subjectId, severity}` only, never the category).
  - Only the gateway may call `SubmitReport`.
- **f. Limits:** 10 reports an hour per member (gateway). A bundle is at most 256 KiB.
- **g. Erasure.**
  - The reporter's erasure removes their link to reports they made (reporter set to null).
  - Reports about an erased member are kept as safety records, pending counsel.
  - **How long reports and evidence are kept is open with counsel** (Dumisani).
- **h. The old `report(input: ReportInput)` field is replaced.** Its plaintext `note` would have sent free text to the server. Nothing used it.

## Consequences
- Moderators can read only what a reporter chose to send, and only in M5.
- Until then, the evidence is stored and can't be read by anyone.
- A key lost before M5 means bundles sealed to it can never be read. Keep the private key backed up in the key store.
