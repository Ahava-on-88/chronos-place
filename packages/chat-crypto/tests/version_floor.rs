//! ADR-0028 a: the locked vodozemac must be 0.11.2 or later (RUSTSEC-2026-0445, RUSTSEC-2026-0451:
//! secrets not zeroized below 0.11.2). Fails the build if Cargo.lock ever says otherwise.

const FLOOR: (u64, u64, u64) = (0, 11, 2);

fn locked_version(lock: &str, name: &str) -> Option<(u64, u64, u64)> {
    let mut lines = lock.lines();
    while let Some(line) = lines.next() {
        if line.trim() == format!("name = \"{name}\"") {
            let version = lines
                .next()?
                .trim()
                .strip_prefix("version = \"")?
                .strip_suffix('"')?;
            let mut parts = version.split('.').map(|p| p.parse::<u64>().ok());
            return Some((parts.next()??, parts.next()??, parts.next()??));
        }
    }
    None
}

#[test]
fn vodozemac_is_at_or_above_the_floor() {
    let lock = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.lock"))
        .expect("Cargo.lock is committed");
    let version = locked_version(&lock, "vodozemac").expect("vodozemac is locked");
    assert!(
        version >= FLOOR,
        "vodozemac {version:?} is below the floor {FLOOR:?} (ADR-0028)"
    );
}

#[test]
fn the_parser_reads_versions() {
    let lock = "[[package]]\nname = \"vodozemac\"\nversion = \"0.11.1\"\n";
    assert_eq!(locked_version(lock, "vodozemac"), Some((0, 11, 1)));
    assert!(locked_version(lock, "vodozemac").unwrap() < FLOOR);
    assert_eq!(locked_version(lock, "other"), None);
}
