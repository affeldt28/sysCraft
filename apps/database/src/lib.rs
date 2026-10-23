//! Native database capabilities. Endpoints come from verified agent ownership, never browser URLs.
mod backup;
pub mod client;
pub mod credentials;
pub mod models;
pub mod monitoring;
mod postgres_permissions;
pub mod provisioning;
pub mod validation;

use thiserror::Error;
#[derive(Debug, Error, PartialEq, Eq)]
pub enum DatabaseError {
    #[error("invalid database configuration")]
    Validation,
    #[error("protected database identity")]
    Protected,
    #[error("database authentication failed")]
    Authentication,
    #[error("database permission denied")]
    Permission,
    #[error("database resource conflict")]
    Conflict,
    #[error("database resource not found")]
    NotFound,
    #[error("database TLS verification failed")]
    Tls,
    #[error("database request timed out")]
    Timeout,
    #[error("database engine mismatch")]
    EngineMismatch,
    #[error("database service unavailable")]
    Unavailable,
}
impl DatabaseError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Validation => "database_validation_error",
            Self::Protected => "database_protected",
            Self::Authentication => "database_authentication_failed",
            Self::Permission => "database_permission_denied",
            Self::Conflict => "database_resource_conflict",
            Self::NotFound => "database_not_found",
            Self::Tls => "database_tls_failed",
            Self::Timeout => "database_timeout",
            Self::EngineMismatch => "database_engine_mismatch",
            Self::Unavailable => "database_unavailable",
        }
    }
}
impl From<sqlx::Error> for DatabaseError {
    fn from(error: sqlx::Error) -> Self {
        match error {
            sqlx::Error::Tls(_) => Self::Tls,
            sqlx::Error::Io(ref error)
                if error
                    .get_ref()
                    .is_some_and(|source| source.is::<rustls::Error>()) =>
            {
                Self::Tls
            }
            sqlx::Error::PoolTimedOut => Self::Timeout,
            sqlx::Error::RowNotFound => Self::NotFound,
            sqlx::Error::Database(ref db) => {
                if let Some(mysql) = db.try_downcast_ref::<sqlx::mysql::MySqlDatabaseError>() {
                    return match mysql.number() {
                        1045 | 1698 => Self::Authentication,
                        1044 | 1142 | 1227 => Self::Permission,
                        1007 | 1050 | 1396 => Self::Conflict,
                        1008 | 1049 | 1146 => Self::NotFound,
                        _ => Self::Unavailable,
                    };
                }
                match db.code().as_deref() {
                    Some("28P01" | "28000") => Self::Authentication,
                    Some("42501" | "0LP01") => Self::Permission,
                    Some("23505" | "42P04" | "42710" | "2BP01") => Self::Conflict,
                    Some("3D000" | "42704") => Self::NotFound,
                    _ => Self::Unavailable,
                }
            }
            _ => Self::Unavailable,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rustls_certificate_errors_wrapped_in_io_keep_their_safe_tls_code() {
        let tls = std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer),
        );
        assert_eq!(
            DatabaseError::from(sqlx::Error::Io(tls)),
            DatabaseError::Tls
        );
        assert_eq!(
            DatabaseError::from(sqlx::Error::Io(
                std::io::ErrorKind::ConnectionRefused.into()
            )),
            DatabaseError::Unavailable
        );
    }
}
