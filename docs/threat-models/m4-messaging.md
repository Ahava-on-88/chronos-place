# M4 threat model: messaging

**Scope:** `services/messaging` (key directory and envelope relay), `packages/chat-crypto` (vodozemac binding), the gateway's chat resolvers and WebSocket, the web chat with its encrypted browser store, chat photos and voice notes, disclosure cards.
**Assets:** message plaintext (device only), Olm identity and session keys, envelopes (ciphertext, up to 30 days), attachments (encrypted blobs), who-talks-to-whom metadata.
**Boundaries crossed:** browser to gateway (GraphQL and WebSocket), gateway to messaging, messaging to matching, browser to object storage for attachments, the member's own device.

## Threats and controls

| STRIDE | Threat | Controls in place |
| --- | --- | --- |
| Spoofing | Someone publishing keys as another member's device | Keys are published only for the token's account; clients verify the signed fallback key when they claim a bundle (ADR-0029 b) |
| Spoofing | A non-match sending messages | Every claim, send and list checks matching's `GetRelationship`: active match and no block either way (ADR-0029 d) |
| Tampering | Altering a message in transit or at rest | Olm (3DH and Double Ratchet) authenticates every message; the server holds ciphertext only (ADR-0003, ADR-0028) |
| Tampering | Swapping an attachment blob | Each file has its own AES-256-GCM key; the key and a SHA-256 of the ciphertext travel only inside the encrypted message (ADR-0032 a) |
| Repudiation | A member denies sending abuse | Reports carry messages the reporter chose, sealed to the moderation key (ADR-0031). The server cannot vouch for content, by design |
| Information disclosure | The server or an attacker on it reading messages | End-to-end encryption; no custom cryptography, the binding only calls vodozemac (spec 5) |
| Information disclosure | Message content in push, email or logs | Push wake-ups carry no content; nothing about messages leaves the relay (ADR-0029 i, M6.1) |
| Information disclosure | Someone else on the device reading chat history | Pickled keys and history encrypted under a non-extractable WebCrypto key; neutral titles; quick exit (ADR-0028, ADR-0030) |
| Information disclosure | A health detail shared in chat outliving the share | Disclosure cards hold a reference, and the recipient fetches through the vault, so revocation works (spec 5) |
| Denial of service | Flooding a member with messages | 30 sends per member per minute at the gateway (ADR-0029 h) |
| Denial of service | Exhausting one-time keys | The signed fallback key keeps new sessions possible (ADR-0029 b) |
| Elevation of privilege | Reading envelopes for another device | Envelopes are listed and acknowledged only for the token's own device (ADR-0029) |

## Open risks

| Risk | Why it is open | Owner |
| --- | --- | --- |
| The server sees who messages whom and when | No sealed sender at launch (ADR-0029 consequences) | Messaging lead |
| Browser key storage is weaker than a hardware keystore | Native SecureStore comes in M8.2 (ADR-0028) | Messaging lead |
| Ciphertext sits in core database backups for up to 30 days | Unreadable without device keys; the erasure ledger covers the vault only (ADR-0029 consequences) | Platform lead |
| No post-quantum key agreement | Not at launch (spec 5) | Messaging lead |
| A malicious browser extension can read the open chat | The web cannot prevent this; members are told chats are kept in the browser | Product owner |
