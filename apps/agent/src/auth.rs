//! Operator-controlled bounded overlap for deployment-time agent credential rotation.
use std::sync::Arc;
use subtle::ConstantTimeEq;
use syscraft_core::ConfigError;
use zeroize::Zeroize;

#[derive(Clone)]
pub struct PreviousToken {
    token: String,
    expires_at: u64,
}
impl Drop for PreviousToken {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}
impl PreviousToken {
    pub fn parse(
        token: String,
        expires_at: &str,
        current: &str,
        now: u64,
    ) -> Result<Self, ConfigError> {
        let expires_at = expires_at
            .parse::<u64>()
            .map_err(|_| ConfigError::Invalid("invalid previous-token expiry"))?;
        if token.len() != 64
            || !token
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || token == current
            || expires_at <= now
            || expires_at > now.saturating_add(1800)
        {
            return Err(ConfigError::Invalid(
                "rotation requires a distinct 64-character hex token and an expiry within 30 minutes",
            ));
        }
        Ok(Self { token, expires_at })
    }
    pub(crate) fn key_at(&self, now: u64) -> Option<&str> {
        (now < self.expires_at).then_some(self.token.as_str())
    }
}
#[derive(Clone)]
pub(crate) struct TokenAuthentication {
    pub current: Arc<String>,
    pub previous: Option<Arc<PreviousToken>>,
}
impl TokenAuthentication {
    pub fn accepts_at(&self, supplied: &str, now: u64) -> bool {
        bool::from(supplied.as_bytes().ct_eq(self.current.as_bytes()))
            || self
                .previous
                .as_ref()
                .and_then(|previous| previous.key_at(now))
                .is_some_and(|key| bool::from(supplied.as_bytes().ct_eq(key.as_bytes())))
    }
    pub fn accepts(&self, supplied: &str) -> bool {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_secs())
            .unwrap_or(u64::MAX);
        self.accepts_at(supplied, now)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unbounded_rotation_and_expires_the_previous_credential() {
        let current = "a".repeat(64);
        let old = "b".repeat(64);
        assert!(PreviousToken::parse(old.clone(), "2801", &current, 1000).is_err());
        assert!(PreviousToken::parse(old.clone(), "1000", &current, 1000).is_err());
        assert!(PreviousToken::parse(current.clone(), "1100", &current, 1000).is_err());
        let auth = TokenAuthentication {
            current: Arc::new(current.clone()),
            previous: Some(Arc::new(
                PreviousToken::parse(old.clone(), "1100", &current, 1000).unwrap(),
            )),
        };
        assert!(auth.accepts_at(&old, 1099));
        assert!(!auth.accepts_at(&old, 1100));
        assert!(auth.accepts_at(&current, 1100));
        assert!(!auth.accepts_at(&"c".repeat(64), 1001));
    }
    #[test]
    fn capability_rotation_preserves_body_binding_and_rejects_expired_signers() {
        use hmac::{Hmac, Mac};
        use sha2::Sha256;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let current = "a".repeat(64);
        let previous = "b".repeat(64);
        let sign = |key: &str, body: &[u8]| {
            let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
            mac.update(format!("{}\nrotation-fixture\n", now + 30).as_bytes());
            mac.update(body);
            mac.finalize()
                .into_bytes()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        };
        let body = b"reviewed capability";
        let expires = (now + 30).to_string();
        let overlap = crate::operations::Store::new(current.clone(), "rotation-fixture".into())
            .with_previous_token(Some(
                PreviousToken::parse(previous.clone(), &(now + 20).to_string(), &current, now)
                    .unwrap(),
            ));
        assert!(
            overlap
                .verify(&expires, &sign(&previous, body), body)
                .is_ok()
        );
        assert!(
            overlap
                .verify(&expires, &sign(&previous, body), b"changed capability")
                .is_err()
        );
        let expired = crate::operations::Store::new(current.clone(), "rotation-fixture".into())
            .with_previous_token(Some(
                PreviousToken::parse(previous.clone(), &(now - 1).to_string(), &current, now - 60)
                    .unwrap(),
            ));
        assert!(
            expired
                .verify(&expires, &sign(&previous, body), body)
                .is_err()
        );
        assert!(
            expired
                .verify(&expires, &sign(&current, body), body)
                .is_ok()
        );
    }
}
