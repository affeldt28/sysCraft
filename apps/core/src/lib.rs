use serde::Serialize;
use thiserror::Error;

/// Public v1 wire contract. Keep packages/api-contract in sync.
#[derive(Debug, Serialize)]
pub struct AgentStatus {
    pub api_version: &'static str,
    pub status: &'static str,
    pub service: &'static str,
    pub version: &'static str,
    pub identity: String,
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("invalid configuration: {0}")]
    Invalid(&'static str),
}
