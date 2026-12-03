//! Report evidence (ADR-0031): sealed on the reporter's device to the moderation public key with
//! HPKE (RFC 9180, base mode: X25519-HKDF-SHA256, HKDF-SHA256, ChaCha20-Poly1305). Sealing is
//! vodozemac's `HpkeSenderChannel`; the report id is the AAD, so a bundle can't be moved to
//! another report. Output: the 32-byte encapsulated key, then the ciphertext.

use vodozemac::Curve25519PublicKey;
use vodozemac::hpke::{HpkeSenderChannel, SenderCreationResult};

use crate::core::Error;

/// Must match `REPORT_EVIDENCE_INFO` in @chronos/contracts/chat.
pub const REPORT_EVIDENCE_INFO: &str = "chronos-report-evidence/1";

/// Seals `plaintext` (the JSON bundle) to the moderation key, bound to `report_id`.
pub fn seal_report_evidence(
    moderation_public_key: &str,
    plaintext: &[u8],
    report_id: &str,
) -> Result<Vec<u8>, Error> {
    let key =
        Curve25519PublicKey::from_base64(moderation_public_key).map_err(|_| Error::InvalidKey)?;
    let SenderCreationResult { message, .. } = HpkeSenderChannel::with_info(REPORT_EVIDENCE_INFO)
        .establish_channel(key, plaintext, report_id.as_bytes())
        .map_err(|_| Error::Encryption)?;
    Ok(message.to_bytes())
}

/// The moderation side (feature `moderation`, never in apps): makes the key pair and opens bundles
/// with the standard HPKE crate, since vodozemac's recipient can't load a stored key.
#[cfg(feature = "moderation")]
pub mod moderation {
    use hpke::aead::ChaCha20Poly1305;
    use hpke::kdf::HkdfSha256;
    use hpke::kem::X25519HkdfSha256;
    use hpke::{Deserializable, Kem, OpModeR, Serializable};

    use super::REPORT_EVIDENCE_INFO;
    use crate::core::Error;

    type Key = <X25519HkdfSha256 as Kem>::PrivateKey;
    type Encapped = <X25519HkdfSha256 as Kem>::EncappedKey;

    /// A new moderation key pair: (private key bytes, public key as unpadded base64).
    pub fn generate_key() -> (Vec<u8>, String) {
        let (private, public) = X25519HkdfSha256::gen_keypair();
        let public = vodozemac::Curve25519PublicKey::from_slice(&public.to_bytes())
            .expect("an X25519 public key is 32 bytes");
        (private.to_bytes().to_vec(), public.to_base64())
    }

    /// Opens a bundle sealed by `seal_report_evidence` for `report_id`.
    pub fn open_report_evidence(
        private_key: &[u8],
        sealed: &[u8],
        report_id: &str,
    ) -> Result<Vec<u8>, Error> {
        if sealed.len() < 32 {
            return Err(Error::InvalidMessage);
        }
        let (encapped, ciphertext) = sealed.split_at(32);
        let key = Key::from_bytes(private_key).map_err(|_| Error::InvalidKey)?;
        let encapped = Encapped::from_bytes(encapped).map_err(|_| Error::InvalidMessage)?;
        let mut context = hpke::setup_receiver::<ChaCha20Poly1305, HkdfSha256, X25519HkdfSha256>(
            &OpModeR::Base,
            &key,
            &encapped,
            REPORT_EVIDENCE_INFO.as_bytes(),
        )
        .map_err(|_| Error::Decryption)?;
        context
            .open(ciphertext, report_id.as_bytes())
            .map_err(|_| Error::Decryption)
    }
}

#[cfg(all(test, feature = "moderation"))]
mod tests {
    use super::moderation::{generate_key, open_report_evidence};
    use super::*;

    const BUNDLE: &[u8] = br#"{"v":1,"note":"synthetic","messages":[]}"#;

    #[test]
    fn moderators_open_what_the_app_sealed() {
        let (private, public) = generate_key();
        assert_eq!(public.len(), 43);
        let sealed = seal_report_evidence(&public, BUNDLE, "report-1").unwrap();
        assert_eq!(
            open_report_evidence(&private, &sealed, "report-1").unwrap(),
            BUNDLE
        );
    }

    #[test]
    fn a_bundle_is_bound_to_its_report_and_its_key() {
        let (private, public) = generate_key();
        let (other, _) = generate_key();
        let sealed = seal_report_evidence(&public, BUNDLE, "report-1").unwrap();
        assert_eq!(
            open_report_evidence(&private, &sealed, "report-2"),
            Err(Error::Decryption)
        );
        assert_eq!(
            open_report_evidence(&other, &sealed, "report-1"),
            Err(Error::Decryption)
        );
        let mut tampered = sealed.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 1;
        assert_eq!(
            open_report_evidence(&private, &tampered, "report-1"),
            Err(Error::Decryption)
        );
        assert_eq!(
            open_report_evidence(&private, &sealed[..10], "report-1"),
            Err(Error::InvalidMessage)
        );
    }

    #[test]
    fn sealing_is_randomised_and_needs_a_real_key() {
        let (_, public) = generate_key();
        let a = seal_report_evidence(&public, BUNDLE, "r").unwrap();
        let b = seal_report_evidence(&public, BUNDLE, "r").unwrap();
        assert_ne!(a, b);
        assert_eq!(
            seal_report_evidence("not a key", BUNDLE, "r"),
            Err(Error::InvalidKey)
        );
    }
}
