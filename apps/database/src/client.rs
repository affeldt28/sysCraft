use crate::{
    DatabaseError,
    credentials::Password,
    models::{Engine, Health},
};
use sqlx::{
    ConnectOptions, Connection,
    mysql::{MySqlConnectOptions, MySqlConnection, MySqlSslMode},
    postgres::{PgConnectOptions, PgConnection, PgSslMode},
};
use std::{
    net::IpAddr,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// Opaque targets cannot be deserialized from signed requests or public API contracts.
/// The agent must verify Docker ownership and endpoint provenance before calling `private_docker`.
pub struct Target {
    host: String,
    port: u16,
    tls: Option<PathBuf>,
}
impl Target {
    pub fn private_docker(address: IpAddr, port: u16) -> Result<Self, DatabaseError> {
        let private = match address {
            IpAddr::V4(v) => v.is_private(),
            IpAddr::V6(v) => v.is_unique_local(),
        };
        if !private || port == 0 {
            return Err(DatabaseError::Validation);
        }
        Ok(Self {
            host: address.to_string(),
            port,
            tls: None,
        })
    }
    pub fn verified_tls(hostname: String, port: u16, ca: PathBuf) -> Result<Self, DatabaseError> {
        if hostname.is_empty()
            || hostname.len() > 253
            || port == 0
            || !ca.is_absolute()
            || !hostname
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b))
        {
            return Err(DatabaseError::Validation);
        }
        Ok(Self {
            host: hostname,
            port,
            tls: Some(ca),
        })
    }
}
/// Deliberately no Debug/Serialize; driver options and connection errors can contain secrets.
pub enum Client {
    Mariadb(Box<MySqlConnection>),
    Postgres(Box<PgConnection>),
}
impl Client {
    pub async fn connect(
        engine: Engine,
        target: &Target,
        username: &str,
        password: &Password,
    ) -> Result<Self, DatabaseError> {
        // Never use the Ferrix control-plane login, cluster bootstrap account or root for probing.
        if !username.starts_with("ferrix_monitor_") && !username.starts_with("ferrix_provision_") {
            return Err(DatabaseError::Protected);
        }
        if username.len() > 63
            || !username
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(DatabaseError::Validation);
        }
        let connection = async {
            match engine {
                Engine::Mariadb => {
                    let mut options = MySqlConnectOptions::new()
                        .host(&target.host)
                        .port(target.port)
                        .username(username)
                        .password(password.expose())
                        .disable_statement_logging();
                    options = match &target.tls {
                        Some(ca) => options.ssl_mode(MySqlSslMode::VerifyIdentity).ssl_ca(ca),
                        None => options.ssl_mode(MySqlSslMode::Disabled),
                    };
                    Ok(Self::Mariadb(Box::new(
                        MySqlConnection::connect_with(&options)
                            .await
                            .map_err(DatabaseError::from)?,
                    )))
                }
                Engine::Postgres => {
                    let mut options = PgConnectOptions::new_without_pgpass()
                        .host(&target.host)
                        .port(target.port)
                        .username(username)
                        .password(password.expose())
                        .database("postgres")
                        .application_name("ferrix-agent-database")
                        .options([("statement_timeout", "5000")])
                        .disable_statement_logging();
                    options = match &target.tls {
                        Some(ca) => options.ssl_mode(PgSslMode::VerifyFull).ssl_root_cert(ca),
                        None => options.ssl_mode(PgSslMode::Disable),
                    };
                    Ok(Self::Postgres(Box::new(
                        PgConnection::connect_with(&options)
                            .await
                            .map_err(DatabaseError::from)?,
                    )))
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(5), connection)
            .await
            .map_err(|_| DatabaseError::Timeout)?
    }
    pub async fn health(&mut self) -> Result<Health, DatabaseError> {
        let query = async {
            let (engine, version) = match self {
                Self::Mariadb(connection) => {
                    let version: String = sqlx::query_scalar("SELECT VERSION()")
                        .fetch_one(&mut **connection)
                        .await
                        .map_err(DatabaseError::from)?;
                    if !version.to_ascii_lowercase().contains("mariadb") {
                        return Err(DatabaseError::EngineMismatch);
                    }
                    (Engine::Mariadb, version)
                }
                Self::Postgres(connection) => {
                    let version: String = sqlx::query_scalar("SHOW server_version")
                        .fetch_one(&mut **connection)
                        .await
                        .map_err(DatabaseError::from)?;
                    (Engine::Postgres, version)
                }
            };
            Ok(Health {
                engine,
                authenticated: true,
                version: version.chars().take(80).collect(),
                sampled_at_unix_seconds: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| DatabaseError::Unavailable)?
                    .as_secs(),
            })
        };
        tokio::time::timeout(Duration::from_secs(5), query)
            .await
            .map_err(|_| DatabaseError::Timeout)?
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_or_loopback_connections_cannot_disable_tls() {
        for ip in ["127.0.0.1", "8.8.8.8", "::1", "2606:4700:4700::1111"] {
            assert!(Target::private_docker(ip.parse().unwrap(), 5432).is_err());
        }
        assert!(Target::private_docker("172.20.0.2".parse().unwrap(), 5432).is_ok());
        assert!(Target::verified_tls("localhost".into(), 5432, "relative.pem".into()).is_err());
    }
    #[tokio::test]
    async fn control_plane_and_root_logins_are_refused_before_connecting() {
        let target = Target::private_docker("172.20.0.2".parse().unwrap(), 5432).unwrap();
        let password = Password::generate().unwrap();
        for user in ["root", "postgres", "ferrix_control", "ferrix_cluster_admin"] {
            assert!(matches!(
                Client::connect(Engine::Postgres, &target, user, &password).await,
                Err(DatabaseError::Protected)
            ));
        }
    }
}
