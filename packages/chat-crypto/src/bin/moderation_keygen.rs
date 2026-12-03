//! Makes the moderation key pair for report evidence (ADR-0031 b).
//!
//!   cargo run --features moderation --bin moderation-keygen -- <private-key-file>
//!
//! Prints the public key (for MODERATION_PUBLIC_KEY) and writes the private key, base64, to the
//! file given, created with owner-only permissions. Store it in the key store and delete the file.
//! Never commit it (CLAUDE.md rule 11).

use std::io::Write;

fn main() {
    let Some(path) = std::env::args().nth(1) else {
        eprintln!("usage: moderation-keygen <private-key-file>");
        std::process::exit(2);
    };
    let (private, public) = chronos_chat_crypto::evidence::moderation::generate_key();
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&path).unwrap_or_else(|_| {
        eprintln!("could not create the private key file (it must not exist yet)");
        std::process::exit(1);
    });
    let encoded = vodozemac::base64_encode(&private);
    file.write_all(encoded.as_bytes())
        .expect("private key written");
    println!("MODERATION_PUBLIC_KEY={public}");
}
