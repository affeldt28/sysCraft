use ferrix_core::ConfigError;
use std::{
    env,
    net::{IpAddr, SocketAddr},
};

pub struct Config {
    pub address: SocketAddr,
    pub token: String,
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::parse(
            &env::var("FERRIX_AGENT_HOST").unwrap_or_else(|_| "127.0.0.1".into()),
            &env::var("FERRIX_AGENT_PORT").unwrap_or_else(|_| "8081".into()),
            env::var("FERRIX_AGENT_TOKEN").unwrap_or_default(),
        )
    }

    fn parse(host: &str, port: &str, token: String) -> Result<Self, ConfigError> {
        let host: IpAddr = host
            .parse()
            .map_err(|_| ConfigError::Invalid("host must be an IP address"))?;
        if !host.is_loopback() {
            return Err(ConfigError::Invalid(
                "agent must bind to a loopback address",
            ));
        }
        let port = port
            .parse::<u16>()
            .ok()
            .filter(|p| *p > 0)
            .ok_or(ConfigError::Invalid("port must be between 1 and 65535"))?;
        if token.len() != 64
            || !token
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(ConfigError::Invalid(
                "FERRIX_AGENT_TOKEN must contain 64 lowercase hex characters; generate with openssl rand -hex 32",
            ));
        }
        Ok(Self {
            address: SocketAddr::new(host, port),
            token,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_missing_token_public_bind_and_invalid_port() {
        assert!(Config::parse("127.0.0.1", "8081", String::new()).is_err());
        assert!(Config::parse("0.0.0.0", "8081", "a".repeat(64)).is_err());
        assert!(Config::parse("127.0.0.1", "0", "a".repeat(64)).is_err());
        assert!(Config::parse("127.0.0.1", "invalid", "a".repeat(64)).is_err());
        assert!(Config::parse("127.0.0.1", "8081", "a".repeat(64)).is_ok());
    }
}
