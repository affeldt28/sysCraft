use std::{env, path::PathBuf};
use syscraft_core::ConfigError;
pub struct Config {
    pub socket: PathBuf,
    pub token: String,
    pub identity: String,
    pub previous_token: Option<crate::auth::PreviousToken>,
}
impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        let mut config = Self::parse(
            env::var("SYSCRAFT_AGENT_SOCKET").unwrap_or_else(|_| "/run/syscraft/agent.sock".into()),
            env::var("SYSCRAFT_AGENT_TOKEN").unwrap_or_default(),
            env::var("SYSCRAFT_AGENT_ID").unwrap_or_else(|_| "syscraft-local".into()),
        )?;
        match (
            env::var("SYSCRAFT_AGENT_PREVIOUS_TOKEN").ok(),
            env::var("SYSCRAFT_AGENT_PREVIOUS_TOKEN_EXPIRES_AT").ok(),
        ) {
            (None, None) => {}
            (Some(token), Some(expires)) => {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|_| ConfigError::Invalid("invalid rotation clock"))?
                    .as_secs();
                let deadline = expires
                    .parse::<u64>()
                    .map_err(|_| ConfigError::Invalid("invalid previous-token expiry"))?;
                if deadline > now {
                    config.previous_token = Some(crate::auth::PreviousToken::parse(
                        token,
                        &expires,
                        &config.token,
                        now,
                    )?);
                } else {
                    tracing::warn!(
                        "previous agent credential has expired; only the current credential is enabled"
                    );
                }
            }
            _ => {
                return Err(ConfigError::Invalid(
                    "previous agent token and expiry must be configured together",
                ));
            }
        }
        Ok(config)
    }
    pub fn parse(socket: String, token: String, identity: String) -> Result<Self, ConfigError> {
        let socket = PathBuf::from(socket);
        if !socket.is_absolute()
            || socket
                .parent()
                .is_none_or(|path| path == std::path::Path::new("/"))
        {
            return Err(ConfigError::Invalid(
                "socket must use an absolute path inside a private directory",
            ));
        }
        if token.len() != 64
            || !token
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(ConfigError::Invalid(
                "SYSCRAFT_AGENT_TOKEN must contain 64 lowercase hex characters",
            ));
        }
        if identity.is_empty()
            || identity.len() > 64
            || !identity
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(ConfigError::Invalid("invalid agent identity"));
        }
        Ok(Self {
            socket,
            token,
            identity,
            previous_token: None,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_configuration() {
        assert!(Config::parse("relative.sock".into(), "a".repeat(64), "local".into()).is_err());
        assert!(
            Config::parse(
                "/tmp/private/agent.sock".into(),
                String::new(),
                "local".into()
            )
            .is_err()
        );
        assert!(
            Config::parse(
                "/tmp/private/agent.sock".into(),
                "a".repeat(64),
                "local".into()
            )
            .is_ok()
        );
    }
}
