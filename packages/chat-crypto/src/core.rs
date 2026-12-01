//! The binding's logic, in plain Rust so it is tested natively. Every cryptographic operation is
//! vodozemac's (ADR-0028 b): this module only converts between vodozemac's types and the strings and
//! bytes the app stores and sends. Errors are fixed values that never carry key material or text.

use vodozemac::olm::{Account, OlmMessage, PreKeyMessage, Session, SessionConfig};
use vodozemac::{Curve25519PublicKey, Ed25519PublicKey, Ed25519Signature};

/// What can go wrong, without any detail that could echo input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("invalid key")]
    InvalidKey,
    #[error("invalid message")]
    InvalidMessage,
    #[error("session could not be created")]
    SessionCreation,
    #[error("message could not be decrypted")]
    Decryption,
    #[error("message could not be encrypted")]
    Encryption,
    #[error("stored state could not be opened")]
    Pickle,
}

/// Olm message types, as vodozemac numbers them.
pub const PRE_KEY: u8 = 0;
pub const MESSAGE: u8 = 1;

/// Every session uses Olm v1 (libolm-compatible MACs), the only stable configuration.
fn config() -> SessionConfig {
    SessionConfig::version_1()
}

fn curve(key: &str) -> Result<Curve25519PublicKey, Error> {
    Curve25519PublicKey::from_base64(key).map_err(|_| Error::InvalidKey)
}

/// One published key: id and public key, both unpadded base64.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicKey {
    pub key_id: String,
    pub public_key: String,
}

/// A member's Olm account: identity keys, one-time keys and the fallback key.
pub struct ChatAccount {
    inner: Account,
}

impl Default for ChatAccount {
    fn default() -> Self {
        Self::new()
    }
}

impl ChatAccount {
    pub fn new() -> Self {
        Self {
            inner: Account::new(),
        }
    }

    /// Curve25519 identity key, unpadded base64.
    pub fn identity_key(&self) -> String {
        self.inner.curve25519_key().to_base64()
    }

    /// Ed25519 signing key, unpadded base64.
    pub fn signing_key(&self) -> String {
        self.inner.ed25519_key().to_base64()
    }

    /// Signs `message` (the text from `@chronos/contracts/chat` `signedKeyMessage`).
    pub fn sign(&self, message: &str) -> String {
        self.inner.sign(message.as_bytes()).to_base64()
    }

    /// Makes `count` new one-time keys and returns every unpublished one.
    pub fn generate_one_time_keys(&mut self, count: usize) -> Vec<PublicKey> {
        self.inner.generate_one_time_keys(count);
        self.unpublished_one_time_keys()
    }

    pub fn unpublished_one_time_keys(&self) -> Vec<PublicKey> {
        let mut keys: Vec<PublicKey> = self
            .inner
            .one_time_keys()
            .into_iter()
            .map(|(id, key)| PublicKey {
                key_id: id.to_base64(),
                public_key: key.to_base64(),
            })
            .collect();
        keys.sort_by(|a, b| a.key_id.cmp(&b.key_id));
        keys
    }

    /// Makes a new fallback key and returns it. The previous one keeps working until the next.
    pub fn generate_fallback_key(&mut self) -> PublicKey {
        self.inner.generate_fallback_key();
        self.unpublished_fallback_key()
            .expect("a fallback key was just generated")
    }

    pub fn unpublished_fallback_key(&self) -> Option<PublicKey> {
        self.inner
            .fallback_key()
            .into_iter()
            .next()
            .map(|(id, key)| PublicKey {
                key_id: id.to_base64(),
                public_key: key.to_base64(),
            })
    }

    /// Call once the server has the keys from the last generate calls.
    pub fn mark_keys_as_published(&mut self) {
        self.inner.mark_keys_as_published();
    }

    /// One-time keys the account still holds the private part of.
    pub fn stored_one_time_key_count(&self) -> usize {
        self.inner.stored_one_time_key_count()
    }

    /// Starts a session with a match's device from the bundle the server handed out. The caller has
    /// checked the key's signature first (`verify_signature`).
    pub fn create_outbound_session(
        &self,
        their_identity_key: &str,
        their_one_time_key: &str,
    ) -> Result<ChatSession, Error> {
        let session = self
            .inner
            .create_outbound_session(
                config(),
                curve(their_identity_key)?,
                curve(their_one_time_key)?,
            )
            .map_err(|_| Error::SessionCreation)?;
        Ok(ChatSession { inner: session })
    }

    /// Accepts the first message of a session. `their_identity_key` is the key the caller trusts for
    /// that match (see `pre_key_identity_key`); a pre-key message from any other key is refused.
    pub fn create_inbound_session(
        &mut self,
        their_identity_key: &str,
        pre_key_message: &[u8],
    ) -> Result<(ChatSession, Vec<u8>), Error> {
        let message =
            PreKeyMessage::from_bytes(pre_key_message).map_err(|_| Error::InvalidMessage)?;
        let result = self
            .inner
            .create_inbound_session(config(), curve(their_identity_key)?, &message)
            .map_err(|_| Error::SessionCreation)?;
        Ok((
            ChatSession {
                inner: result.session,
            },
            result.plaintext,
        ))
    }

    /// The account, encrypted with a 32-byte pickle key (ADR-0028 c), as text to store.
    pub fn pickle(&self, pickle_key: &[u8; 32]) -> String {
        self.inner.pickle().encrypt(pickle_key)
    }

    pub fn from_pickle(pickled: &str, pickle_key: &[u8; 32]) -> Result<Self, Error> {
        let pickle = vodozemac::olm::AccountPickle::from_encrypted(pickled, pickle_key)
            .map_err(|_| Error::Pickle)?;
        Ok(Self {
            inner: Account::from_pickle(pickle),
        })
    }
}

/// One Olm session with one match's device (a Double Ratchet).
pub struct ChatSession {
    inner: Session,
}

impl ChatSession {
    /// Identifies the session; the same on both devices.
    pub fn session_id(&self) -> String {
        self.inner.session_id()
    }

    /// Encrypts one message: its Olm type (`PRE_KEY` until the other side has replied) and bytes.
    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<(u8, Vec<u8>), Error> {
        let message = self
            .inner
            .encrypt(plaintext)
            .map_err(|_| Error::Encryption)?;
        let (kind, bytes) = message.to_parts();
        Ok((kind as u8, bytes))
    }

    pub fn decrypt(&mut self, kind: u8, ciphertext: &[u8]) -> Result<Vec<u8>, Error> {
        let message =
            OlmMessage::from_parts(kind as usize, ciphertext).map_err(|_| Error::InvalidMessage)?;
        self.inner.decrypt(&message).map_err(|_| Error::Decryption)
    }

    /// Whether a pre-key message belongs to this session (a resend of the first message).
    pub fn matches_pre_key(&self, pre_key_message: &[u8]) -> bool {
        PreKeyMessage::from_bytes(pre_key_message)
            .map(|m| m.session_id() == self.inner.session_id())
            .unwrap_or(false)
    }

    pub fn pickle(&self, pickle_key: &[u8; 32]) -> String {
        self.inner.pickle().encrypt(pickle_key)
    }

    pub fn from_pickle(pickled: &str, pickle_key: &[u8; 32]) -> Result<Self, Error> {
        let pickle = vodozemac::olm::SessionPickle::from_encrypted(pickled, pickle_key)
            .map_err(|_| Error::Pickle)?;
        Ok(Self {
            inner: Session::from_pickle(pickle),
        })
    }
}

/// The sender's Curve25519 identity key named inside a pre-key message, so the app can compare it
/// with the key it trusts for that match before accepting the session.
pub fn pre_key_identity_key(pre_key_message: &[u8]) -> Result<String, Error> {
    PreKeyMessage::from_bytes(pre_key_message)
        .map(|m| m.identity_key().to_base64())
        .map_err(|_| Error::InvalidMessage)
}

/// Checks an Ed25519 signature by `signing_key` over `message` (a key's `signedKeyMessage` text).
pub fn verify_signature(signing_key: &str, message: &str, signature: &str) -> bool {
    let (Ok(key), Ok(signature)) = (
        Ed25519PublicKey::from_base64(signing_key),
        Ed25519Signature::from_base64(signature),
    ) else {
        return false;
    };
    key.verify(message.as_bytes(), &signature).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICKLE_KEY: [u8; 32] = [7; 32];

    /// The text the app signs for a key (mirrors `signedKeyMessage` in @chronos/contracts/chat).
    fn signed(kind: &str, key: &PublicKey) -> String {
        format!("chronos-{kind}-key/1|{}|{}", key.key_id, key.public_key)
    }

    /// Alice starts a session with Bob from his published keys, as the app will.
    fn handshake() -> (ChatAccount, ChatAccount, ChatSession, ChatSession) {
        let alice = ChatAccount::new();
        let mut bob = ChatAccount::new();
        let otk = bob.generate_one_time_keys(1).remove(0);
        let signature = bob.sign(&signed("one-time", &otk));
        assert!(verify_signature(
            &bob.signing_key(),
            &signed("one-time", &otk),
            &signature
        ));
        bob.mark_keys_as_published();

        let mut outbound = alice
            .create_outbound_session(&bob.identity_key(), &otk.public_key)
            .unwrap();
        let (kind, first) = outbound.encrypt(b"hello").unwrap();
        assert_eq!(kind, PRE_KEY);
        assert_eq!(pre_key_identity_key(&first).unwrap(), alice.identity_key());
        let (inbound, plaintext) = bob
            .create_inbound_session(&alice.identity_key(), &first)
            .unwrap();
        assert_eq!(plaintext, b"hello");
        assert_eq!(inbound.session_id(), outbound.session_id());
        (alice, bob, outbound, inbound)
    }

    #[test]
    fn keys_are_unpadded_base64_of_the_right_length() {
        let mut account = ChatAccount::new();
        assert_eq!(account.identity_key().len(), 43);
        assert_eq!(account.signing_key().len(), 43);
        assert_eq!(account.sign("x").len(), 86);
        let keys = account.generate_one_time_keys(3);
        assert_eq!(keys.len(), 3);
        assert!(
            keys.iter()
                .all(|k| k.public_key.len() == 43 && !k.key_id.is_empty())
        );
        assert_eq!(account.generate_fallback_key().public_key.len(), 43);
        account.mark_keys_as_published();
        assert!(account.unpublished_one_time_keys().is_empty());
        assert!(account.unpublished_fallback_key().is_none());
    }

    #[test]
    fn two_devices_talk_both_ways() {
        let (_alice, _bob, mut outbound, mut inbound) = handshake();
        let (kind, reply) = inbound.encrypt(b"hi back").unwrap();
        assert_eq!(kind, MESSAGE);
        assert_eq!(outbound.decrypt(kind, &reply).unwrap(), b"hi back");
        // Once Bob has replied, Alice's messages are ordinary ones.
        let (kind, next) = outbound.encrypt(b"great").unwrap();
        assert_eq!(kind, MESSAGE);
        assert_eq!(inbound.decrypt(kind, &next).unwrap(), b"great");
    }

    #[test]
    fn falls_back_to_the_fallback_key() {
        let alice = ChatAccount::new();
        let mut bob = ChatAccount::new();
        let fallback = bob.generate_fallback_key();
        bob.mark_keys_as_published();
        let mut outbound = alice
            .create_outbound_session(&bob.identity_key(), &fallback.public_key)
            .unwrap();
        let (_, first) = outbound.encrypt(b"via fallback").unwrap();
        let (_, plaintext) = bob
            .create_inbound_session(&alice.identity_key(), &first)
            .unwrap();
        assert_eq!(plaintext, b"via fallback");
    }

    #[test]
    fn refuses_a_pre_key_message_from_an_identity_it_does_not_expect() {
        let (alice, mut bob, _, _) = handshake();
        let mallory = ChatAccount::new();
        let otk = bob.generate_one_time_keys(1).remove(0);
        bob.mark_keys_as_published();
        let mut session = mallory
            .create_outbound_session(&bob.identity_key(), &otk.public_key)
            .unwrap();
        let (_, first) = session.encrypt(b"pretending").unwrap();
        // Bob expects Alice's key for this match; Mallory's message names Mallory's.
        assert_eq!(
            bob.create_inbound_session(&alice.identity_key(), &first)
                .err(),
            Some(Error::SessionCreation)
        );
    }

    #[test]
    fn a_one_time_key_works_once() {
        let alice = ChatAccount::new();
        let mut bob = ChatAccount::new();
        let otk = bob.generate_one_time_keys(1).remove(0);
        bob.mark_keys_as_published();
        let mut first_session = alice
            .create_outbound_session(&bob.identity_key(), &otk.public_key)
            .unwrap();
        let (_, first) = first_session.encrypt(b"one").unwrap();
        bob.create_inbound_session(&alice.identity_key(), &first)
            .unwrap();
        assert_eq!(bob.stored_one_time_key_count(), 0);
        let mut second_session = alice
            .create_outbound_session(&bob.identity_key(), &otk.public_key)
            .unwrap();
        let (_, second) = second_session.encrypt(b"two").unwrap();
        assert!(
            bob.create_inbound_session(&alice.identity_key(), &second)
                .is_err()
        );
    }

    #[test]
    fn tampered_or_garbled_messages_are_refused_without_detail() {
        let (_alice, _bob, mut outbound, mut inbound) = handshake();
        let (kind, mut bytes) = inbound.encrypt(b"reply").unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 1;
        assert_eq!(outbound.decrypt(kind, &bytes), Err(Error::Decryption));
        assert_eq!(
            outbound.decrypt(kind, b"garbage"),
            Err(Error::InvalidMessage)
        );
        assert_eq!(outbound.decrypt(9, &bytes), Err(Error::InvalidMessage));
        assert_eq!(pre_key_identity_key(b"garbage"), Err(Error::InvalidMessage));
        assert!(
            ChatAccount::new()
                .create_outbound_session("not a key", "nor this")
                .is_err()
        );
    }

    #[test]
    fn signatures_check_the_signer_the_text_and_the_kind() {
        let mut bob = ChatAccount::new();
        let other = ChatAccount::new();
        let key = bob.generate_one_time_keys(1).remove(0);
        let text = signed("one-time", &key);
        let signature = bob.sign(&text);
        assert!(verify_signature(&bob.signing_key(), &text, &signature));
        assert!(!verify_signature(&other.signing_key(), &text, &signature));
        assert!(!verify_signature(
            &bob.signing_key(),
            &signed("fallback", &key),
            &signature
        ));
        assert!(!verify_signature("nope", &text, &signature));
        assert!(!verify_signature(&bob.signing_key(), &text, "nope"));
    }

    #[test]
    fn state_survives_pickling_and_needs_the_right_key() {
        let (alice, bob, outbound, inbound) = handshake();
        let restored = ChatAccount::from_pickle(&alice.pickle(&PICKLE_KEY), &PICKLE_KEY).unwrap();
        assert_eq!(restored.identity_key(), alice.identity_key());
        assert!(ChatAccount::from_pickle(&bob.pickle(&PICKLE_KEY), &[8; 32]).is_err());

        let mut outbound =
            ChatSession::from_pickle(&outbound.pickle(&PICKLE_KEY), &PICKLE_KEY).unwrap();
        let mut inbound =
            ChatSession::from_pickle(&inbound.pickle(&PICKLE_KEY), &PICKLE_KEY).unwrap();
        let (kind, bytes) = outbound.encrypt(b"after restart").unwrap();
        assert_eq!(inbound.decrypt(kind, &bytes).unwrap(), b"after restart");
        assert!(ChatSession::from_pickle(&outbound.pickle(&PICKLE_KEY), &[0; 32]).is_err());
        assert!(ChatSession::from_pickle("not a pickle", &PICKLE_KEY).is_err());
    }

    #[test]
    fn recognises_a_resent_first_message() {
        let alice = ChatAccount::new();
        let mut bob = ChatAccount::new();
        let otk = bob.generate_one_time_keys(1).remove(0);
        bob.mark_keys_as_published();
        let mut outbound = alice
            .create_outbound_session(&bob.identity_key(), &otk.public_key)
            .unwrap();
        let (_, first) = outbound.encrypt(b"one").unwrap();
        let (_, again) = outbound.encrypt(b"one, resent").unwrap();
        let (mut inbound, _) = bob
            .create_inbound_session(&alice.identity_key(), &first)
            .unwrap();
        assert!(inbound.matches_pre_key(&again));
        assert_eq!(inbound.decrypt(PRE_KEY, &again).unwrap(), b"one, resent");
        assert!(!inbound.matches_pre_key(b"garbage"));
    }

    #[test]
    fn errors_never_carry_input() {
        for error in [
            Error::InvalidKey,
            Error::InvalidMessage,
            Error::SessionCreation,
            Error::Decryption,
            Error::Encryption,
            Error::Pickle,
        ] {
            let text = error.to_string();
            assert!(text.len() < 40 && !text.contains('|'), "{text}");
        }
    }
}
