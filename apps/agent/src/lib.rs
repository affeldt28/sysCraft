pub mod auth;
pub mod backup;
pub mod config;
pub mod error;
pub mod routes;

pub mod docker;
pub mod monitor;
pub mod services;

pub mod operations;

pub mod mutations;

pub mod files;
pub mod git_deploy;
pub mod github;
pub mod hosting;

pub mod proxy;

pub use syscraft_database as database;

pub mod databases;

mod database_provisioning;

pub mod database_websites;

pub mod remote;
pub mod security;
pub mod updater;

pub mod host_packages;

pub(crate) mod validate {
    use crate::error::ApiError;

    pub(crate) fn is_hex_64_lower(value: &str) -> bool {
        value.len() == 64
            && value
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }

    pub(crate) fn is_hex_64_any(value: &str) -> bool {
        value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
    }

    pub(crate) fn is_valid_hostname(value: &str) -> bool {
        value.len() <= 253
            && value.contains('.')
            && value.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
    }

    pub(crate) fn is_valid_relative_path(path: &str) -> bool {
        !path.is_empty()
            && path.len() <= 200
            && !path.starts_with('/')
            && path.split('/').all(|p| {
                p == "."
                    || (!p.is_empty()
                        && p != ".."
                        && p.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)))
            })
    }

    pub(crate) fn hosting_port(env_key: &str, default: &str) -> Result<u16, ApiError> {
        std::env::var(env_key)
            .unwrap_or_else(|_| default.into())
            .parse::<u16>()
            .ok()
            .filter(|p| *p > 0)
            .ok_or(ApiError::Validation)
    }
}
