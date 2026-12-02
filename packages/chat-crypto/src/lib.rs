//! Chronos Place chat encryption: a thin binding over vodozemac's Olm (ADR-0028).
//!
//! `core` holds all the logic in plain Rust and is tested natively; `wasm` maps it to JavaScript
//! for the web app (the `bindings` feature). Neither contains cryptography of its own.
#![forbid(unsafe_code)]

pub mod core;

#[cfg(feature = "bindings")]
mod wasm;
