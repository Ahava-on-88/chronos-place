//! JavaScript bindings (wasm-bindgen). Only conversions: every operation is in `core`. Errors cross
//! as fixed strings from `core::Error`, never with input in them.

use wasm_bindgen::prelude::*;

use crate::core;

fn js_error(error: core::Error) -> JsError {
    JsError::new(&error.to_string())
}

fn pickle_key(key: &[u8]) -> Result<[u8; 32], JsError> {
    key.try_into()
        .map_err(|_| JsError::new("pickle key must be 32 bytes"))
}

/// One published key, for the app to sign and upload.
#[wasm_bindgen(getter_with_clone)]
pub struct PublicKey {
    #[wasm_bindgen(js_name = keyId)]
    pub key_id: String,
    #[wasm_bindgen(js_name = publicKey)]
    pub public_key: String,
}

impl From<core::PublicKey> for PublicKey {
    fn from(key: core::PublicKey) -> Self {
        Self {
            key_id: key.key_id,
            public_key: key.public_key,
        }
    }
}

/// An encrypted message: its Olm type (0 pre-key, 1 message) and bytes.
#[wasm_bindgen(getter_with_clone)]
pub struct Encrypted {
    pub kind: u8,
    pub ciphertext: Vec<u8>,
}

/// A new inbound session and the first message's plaintext.
#[wasm_bindgen]
pub struct Inbound {
    session: Option<ChatSession>,
    plaintext: Vec<u8>,
}

#[wasm_bindgen]
impl Inbound {
    /// Takes the session; call once.
    #[wasm_bindgen(js_name = takeSession)]
    pub fn take_session(&mut self) -> Option<ChatSession> {
        self.session.take()
    }

    #[wasm_bindgen(getter)]
    pub fn plaintext(&self) -> Vec<u8> {
        self.plaintext.clone()
    }
}

#[wasm_bindgen]
pub struct ChatAccount {
    inner: core::ChatAccount,
}

#[wasm_bindgen]
impl ChatAccount {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: core::ChatAccount::new(),
        }
    }

    #[wasm_bindgen(js_name = fromPickle)]
    pub fn from_pickle(pickled: &str, key: &[u8]) -> Result<ChatAccount, JsError> {
        Ok(Self {
            inner: core::ChatAccount::from_pickle(pickled, &pickle_key(key)?).map_err(js_error)?,
        })
    }

    pub fn pickle(&self, key: &[u8]) -> Result<String, JsError> {
        Ok(self.inner.pickle(&pickle_key(key)?))
    }

    #[wasm_bindgen(getter, js_name = identityKey)]
    pub fn identity_key(&self) -> String {
        self.inner.identity_key()
    }

    #[wasm_bindgen(getter, js_name = signingKey)]
    pub fn signing_key(&self) -> String {
        self.inner.signing_key()
    }

    pub fn sign(&self, message: &str) -> String {
        self.inner.sign(message)
    }

    #[wasm_bindgen(js_name = generateOneTimeKeys)]
    pub fn generate_one_time_keys(&mut self, count: usize) -> Vec<PublicKey> {
        self.inner
            .generate_one_time_keys(count)
            .into_iter()
            .map(Into::into)
            .collect()
    }

    #[wasm_bindgen(js_name = unpublishedOneTimeKeys)]
    pub fn unpublished_one_time_keys(&self) -> Vec<PublicKey> {
        self.inner
            .unpublished_one_time_keys()
            .into_iter()
            .map(Into::into)
            .collect()
    }

    #[wasm_bindgen(js_name = generateFallbackKey)]
    pub fn generate_fallback_key(&mut self) -> PublicKey {
        self.inner.generate_fallback_key().into()
    }

    #[wasm_bindgen(js_name = unpublishedFallbackKey)]
    pub fn unpublished_fallback_key(&self) -> Option<PublicKey> {
        self.inner.unpublished_fallback_key().map(Into::into)
    }

    #[wasm_bindgen(js_name = markKeysAsPublished)]
    pub fn mark_keys_as_published(&mut self) {
        self.inner.mark_keys_as_published();
    }

    #[wasm_bindgen(getter, js_name = storedOneTimeKeyCount)]
    pub fn stored_one_time_key_count(&self) -> usize {
        self.inner.stored_one_time_key_count()
    }

    #[wasm_bindgen(js_name = createOutboundSession)]
    pub fn create_outbound_session(
        &self,
        their_identity_key: &str,
        their_one_time_key: &str,
    ) -> Result<ChatSession, JsError> {
        Ok(ChatSession {
            inner: self
                .inner
                .create_outbound_session(their_identity_key, their_one_time_key)
                .map_err(js_error)?,
        })
    }

    #[wasm_bindgen(js_name = createInboundSession)]
    pub fn create_inbound_session(
        &mut self,
        their_identity_key: &str,
        pre_key_message: &[u8],
    ) -> Result<Inbound, JsError> {
        let (session, plaintext) = self
            .inner
            .create_inbound_session(their_identity_key, pre_key_message)
            .map_err(js_error)?;
        Ok(Inbound {
            session: Some(ChatSession { inner: session }),
            plaintext,
        })
    }
}

impl Default for ChatAccount {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
pub struct ChatSession {
    inner: core::ChatSession,
}

#[wasm_bindgen]
impl ChatSession {
    #[wasm_bindgen(js_name = fromPickle)]
    pub fn from_pickle(pickled: &str, key: &[u8]) -> Result<ChatSession, JsError> {
        Ok(Self {
            inner: core::ChatSession::from_pickle(pickled, &pickle_key(key)?).map_err(js_error)?,
        })
    }

    pub fn pickle(&self, key: &[u8]) -> Result<String, JsError> {
        Ok(self.inner.pickle(&pickle_key(key)?))
    }

    #[wasm_bindgen(getter, js_name = sessionId)]
    pub fn session_id(&self) -> String {
        self.inner.session_id()
    }

    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Encrypted, JsError> {
        let (kind, ciphertext) = self.inner.encrypt(plaintext).map_err(js_error)?;
        Ok(Encrypted { kind, ciphertext })
    }

    pub fn decrypt(&mut self, kind: u8, ciphertext: &[u8]) -> Result<Vec<u8>, JsError> {
        self.inner.decrypt(kind, ciphertext).map_err(js_error)
    }

    #[wasm_bindgen(js_name = matchesPreKey)]
    pub fn matches_pre_key(&self, pre_key_message: &[u8]) -> bool {
        self.inner.matches_pre_key(pre_key_message)
    }
}

#[wasm_bindgen(js_name = preKeyIdentityKey)]
pub fn pre_key_identity_key(pre_key_message: &[u8]) -> Result<String, JsError> {
    core::pre_key_identity_key(pre_key_message).map_err(js_error)
}

#[wasm_bindgen(js_name = verifySignature)]
pub fn verify_signature(signing_key: &str, message: &str, signature: &str) -> bool {
    core::verify_signature(signing_key, message, signature)
}

/// Seals a report's evidence bundle to the moderation key, bound to the report id (ADR-0031).
#[wasm_bindgen(js_name = sealReportEvidence)]
pub fn seal_report_evidence(
    moderation_public_key: &str,
    plaintext: &[u8],
    report_id: &str,
) -> Result<Vec<u8>, JsError> {
    crate::evidence::seal_report_evidence(moderation_public_key, plaintext, report_id)
        .map_err(js_error)
}
