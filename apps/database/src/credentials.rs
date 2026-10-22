use crate::DatabaseError;
use zeroize::Zeroizing;
pub struct Password(Zeroizing<String>);
impl Password {
    pub fn new(value: String) -> Result<Self, DatabaseError> {
        let value = Zeroizing::new(value);
        if !(24..=128).contains(&value.len()) || value.contains(['\0', '\n', '\r']) {
            return Err(DatabaseError::Validation);
        }
        Ok(Self(value))
    }
    pub fn generate() -> Result<Self, DatabaseError> {
        use std::fmt::Write;
        let mut bytes = Zeroizing::new([0u8; 32]);
        getrandom::fill(bytes.as_mut()).map_err(|_| DatabaseError::Unavailable)?;
        let mut text = Zeroizing::new(String::with_capacity(64));
        for byte in bytes.iter() {
            write!(&mut *text, "{byte:02x}").map_err(|_| DatabaseError::Unavailable)?;
        }
        Ok(Self(text))
    }
    pub fn expose(&self) -> &str {
        &self.0
    }
}
impl std::fmt::Debug for Password {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Password([REDACTED])")
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secrets_are_random_bounded_and_never_debugged_or_serialized() {
        let a = Password::generate().unwrap();
        let b = Password::generate().unwrap();
        assert_eq!(a.expose().len(), 64);
        assert_ne!(a.expose(), b.expose());
        assert_eq!(format!("{a:?}"), "Password([REDACTED])");
        assert!(Password::new("short".into()).is_err());
        assert!(Password::new(format!("{}\n", "x".repeat(32))).is_err());
    }
}
