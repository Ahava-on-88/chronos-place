# ADR-0028: Chat encryption with vodozemac (Olm) on every platform

Status: Accepted (2026-11-29, product owner chose vodozemac for web chat, M4.1). Supersedes the protocol and library choice in ADR-0003; the rest of ADR-0003 stands. Resolves the web E2EE open question in ADR-0017.

## Context
- **ADR-0003** chose the Signal Protocol through Signal's official libsignal, and ruled out home-made crypto and unaudited ports.
- **ADR-0017** made the member app web-first and left web E2EE open: build libsignal to WebAssembly ourselves (with an audit), or hold chat until the native app (M8).
- **M4.1 findings (2026-11-29):**
  - libsignal ships bindings for Java, Swift and TypeScript on Node.js, with no browser build. Community WebAssembly builds are unmaintained and hit build failures. A browser build would be ours to maintain and audit.
  - libsignal is AGPL-3.0. Shipping it to members' devices is distribution, so the client would have to be published under the AGPL unless Signal grants another licence.
  - vodozemac (matrix-org) is a Rust implementation of Olm (3DH key agreement plus Double Ratchet) and Megolm. It is Apache-2.0, compiles to WebAssembly, and is what Element uses in the browser through matrix-sdk-crypto-wasm. Least Authority audited it in 2022.
  - Advisories RUSTSEC-2026-0445 and RUSTSEC-2026-0451 (published 2026-11-06, secrets not zeroized) affect every release below 0.11.2 and are fixed in 0.11.2. Issues were also disclosed publicly in February 2026; the pre-launch review (decision f) must confirm they are fixed.

## Decisions
- **a. Protocol: Olm, through vodozemac 0.11.2 or later, on every platform.**
  - Web members and (from M8) native members talk to each other, so there is one protocol, not one per platform.
  - 1:1 chats use Olm sessions only. Megolm (group sessions) is not used at GA.
  - The version floor is enforced: the lockfile is checked in CI (OSV-Scanner already reads `Cargo.lock`), and a release below 0.11.2 fails the build.
- **b. Our own thin binding, no third-party wrapper.**
  - A small Rust crate, `packages/chat-crypto/` (wasm-bindgen for the web; uniffi for native in M8), exposes only what chat needs: create an account, publish keys, start and receive sessions, encrypt, decrypt, pickle and unpickle.
  - The binding contains no cryptography of its own: no key derivation, no ciphers, no random-number code beyond what vodozemac calls. Every primitive comes from vodozemac.
  - We do not use the community npm wrappers (for example `@dtelecom/vodozemac-wasm`, `@towns-protocol/vodozemac`), which are unreviewed. We also do not use matrix-sdk-crypto-wasm: it is official, but it is built around Matrix identifiers, events and server APIs that we do not run.
  - This adds a Rust toolchain (stable, pinned with `rust-toolchain.toml`) and `wasm-bindgen`/`wasm-pack` to the build. This ADR is the approval that CLAUDE.md requires for a major dependency.
- **c. Key storage on the web.**
  - vodozemac's account and session state is pickled, encrypted with a 32-byte pickle key, and kept in IndexedDB.
  - The pickle key is wrapped by a non-extractable AES-GCM WebCrypto key, stored in the same IndexedDB. Script on our origin can use it but can't read it out.
  - Signing out, or erasure, deletes the database. On native (M8), the pickle key moves to Keychain/Keystore, as ADR-0003 planned.
- **d. What the server stores stays as in ADR-0003, in Olm's terms.** The messaging service stores only:
  - per device: the identity keys (Curve25519 and Ed25519), a signed fallback key and a pool of one-time keys, all public;
  - encrypted envelopes until delivered, 30 days at most.

  It sees no content. Every key record carries a device id, so multiple devices can be added later.
- **e. Unchanged from ADR-0003:**
  - messaging only between matched members with no block;
  - media encrypted client-side with a per-file key carried inside the message, S3 holding ciphertext only;
  - reporting by local decryption of the chosen messages, encrypted to the moderation key;
  - one device per account at GA.
- **f. Independent review before launch.** Before chat reaches members (M7 at the latest), an external reviewer checks:
  - the binding crate;
  - the pinned vodozemac version against all public disclosures, including those from February and November 2026;
  - how keys are stored on the web.

  This joins the M7 penetration test.

## Consequences
- **No post-quantum protection.** Olm's key agreement is classical (Curve25519). Someone who records traffic now and has a capable quantum computer later could decrypt it. libsignal's PQXDH would have covered this. We accept the risk at GA and will revisit when vodozemac adds a post-quantum option.
- **Browser keys are weaker than phone keys.** Malware on the computer, a malicious browser extension, or a shared or borrowed browser can reach keys that a hardware keystore would protect. A cross-site scripting bug on our origin could use the wrapping key while the page is open.
  - Mitigations: the strict CSP from ADR-0017, idle sign-out, and no third-party script.
  - Member copy will advise against chatting from shared computers; the wording needs product approval in M4.3.
- **We maintain a small Rust crate** and must update vodozemac when advisories land. Dependabot covers Cargo.
- **The AGPL question no longer blocks M4,** because libsignal is no longer used. It applies again only if we ever bring libsignal back, for example for post-quantum protection. It is recorded for counsel (Dumisani) as a question for that case.

## Follow-ups
- M4.2: key directory and envelope relay, storing Olm key bundles (decision d).
- M4.3: the `packages/chat-crypto` crate and the web chat, with key storage as in decision c.
- Spec section 5 is updated to match.
