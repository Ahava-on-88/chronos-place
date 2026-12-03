# @chronos/chat-crypto

Chat encryption for Chronos Place ([ADR-0028](../../docs/adr/0028-chat-encryption-vodozemac.md)). It is a thin Rust binding over [vodozemac](https://github.com/matrix-org/vodozemac)'s Olm, compiled to WebAssembly for the web app (and, in M8, through uniffi for native).

- **No cryptography of its own.** Key agreement, the Double Ratchet, signatures, pickling and randomness all come from vodozemac. This crate only converts between vodozemac's types and the strings and bytes the app stores and sends.
- **vodozemac 0.11.2 or later** (RUSTSEC-2026-0445, RUSTSEC-2026-0451). `Cargo.lock` pins it, and `tests/version_floor.rs` fails below the floor. OSV-Scanner and Dependabot cover `Cargo.lock`.
- **Olm v1 sessions only.** libolm pickle compatibility is off.
- **Errors** are fixed strings (`invalid key`, `message could not be decrypted`…) that never carry input.
- **Layout:**
  - `src/core.rs`: all the logic, in plain Rust, tested natively.
  - `src/wasm.rs`: the JavaScript mapping (feature `bindings`).
- **What the app does with it** (M4.3):
  - signs every one-time and fallback key over `signedKeyMessage` from `@chronos/contracts/chat`;
  - checks a match's key signatures with `verifySignature` before starting a session;
  - accepts a pre-key message only from the identity key it trusts for that match (`preKeyIdentityKey`).

## Report evidence (ADR-0031)

- `sealReportEvidence(publicKey, bundle, reportId)` seals a report's chosen messages and note to the moderation key. It uses vodozemac's HPKE sender (RFC 9180, X25519-HKDF-SHA256, ChaCha20-Poly1305, info `chronos-report-evidence/1`), with the report id as AAD.
- The `moderation` feature (never in apps) adds the opener and the key generator. They use the `hpke` crate that vodozemac uses, because vodozemac's recipient can't load a stored key. The tests open what vodozemac sealed.
- `pnpm --filter @chronos/chat-crypto moderation:keygen <file>` prints `MODERATION_PUBLIC_KEY` and writes the private key, mode 0600, to a new file. Move it into the key store and delete the file. Never commit it.

## Commands

```sh
pnpm --filter @chronos/chat-crypto test         # cargo test (Rust only; no browser needed)
pnpm --filter @chronos/chat-crypto lint         # rustfmt + clippy, with the bindings
pnpm --filter @chronos/chat-crypto build:wasm   # WebAssembly + JS glue into pkg/ (needs the target and wasm-bindgen-cli)
```

`build:wasm` needs `rustup target add wasm32-unknown-unknown` and `cargo install wasm-bindgen-cli --version 0.2.130` (it must match the `wasm-bindgen` crate). The browser backend for randomness is selected in `.cargo/config.toml`.

**Not yet pinned:** a `rust-toolchain.toml` pinning Rust 1.97.0 (ADR-0028 b). Rustup downloads from `static.rust-lang.org`, which the build sandbox used so far can't reach. Until then, `rust-version = "1.89"` in `Cargo.toml` (vodozemac's minimum) is the floor.
