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
        // Never use the SysCraft control-plane login, cluster bootstrap account or root for probing.
        if !username.starts_with("syscraft_monitor_")
            && !username.starts_with("syscraft_provision_")
        {
            return Err(DatabaseError::Protected);
        }
        if username.len() > 63
            || !username
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(DatabaseError::Validation);
        }
        Self::connect_internal(engine, target, username, password, None).await
    }
    /// Initial setup only, after verifying this newly allocated container and its empty storage.
    /// This is never used by health or routine provisioning callers.
    pub async fn bootstrap(
        engine: Engine,
        target: &Target,
        password: &Password,
        provision_user: &str,
        provision_password: &Password,
        monitor_user: &str,
        monitor_password: &Password,
    ) -> Result<(), DatabaseError> {
        let expected = |name: &str, prefix: &str| {
            name.starts_with(prefix)
                && name.len() <= 63
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        };
        if !expected(provision_user, "syscraft_provision_")
            || !expected(monitor_user, "syscraft_monitor_")
        {
            return Err(DatabaseError::Validation);
        }
        // Generated passwords only: DDL does not uniformly accept bind parameters for password literals.
        let literal = |p: &Password| {
            if p.expose().len() == 64 && p.expose().bytes().all(|b| b.is_ascii_hexdigit()) {
                Ok(format!("'{}'", p.expose()))
            } else {
                Err(DatabaseError::Validation)
            }
        };
        let admin = literal(provision_password)?;
        let monitor = literal(monitor_password)?;
        let mut client = Self::connect_internal(
            engine,
            target,
            match engine {
                Engine::Mariadb => "root",
                Engine::Postgres => "postgres",
            },
            password,
            None,
        )
        .await?;
        match &mut client {
            Self::Mariadb(c) => {
                for statement in [
                    format!("CREATE USER '{provision_user}'@'%' IDENTIFIED BY {admin}"),
                    format!(
                        "GRANT CREATE, DROP, ALTER, INDEX, SELECT, INSERT, UPDATE, DELETE, EXECUTE, TRIGGER, SHOW VIEW, CREATE VIEW, CREATE ROUTINE, ALTER ROUTINE, SHOW CREATE ROUTINE, CREATE TEMPORARY TABLES, LOCK TABLES, EVENT, CREATE USER ON *.* TO '{provision_user}'@'%' WITH GRANT OPTION"
                    ),
                    format!("CREATE USER '{monitor_user}'@'%' IDENTIFIED BY {monitor}"),
                    format!("GRANT PROCESS ON *.* TO '{monitor_user}'@'%'"),
                ] {
                    sqlx::query(sqlx::AssertSqlSafe(statement.as_str()))
                        .execute(&mut **c)
                        .await
                        .map_err(DatabaseError::from)?;
                }
            }
            Self::Postgres(c) => {
                for statement in [
                    format!(
                        "CREATE ROLE \"{provision_user}\" LOGIN CREATEDB CREATEROLE NOSUPERUSER NOREPLICATION NOBYPASSRLS PASSWORD {admin}"
                    ),
                    format!(
                        "CREATE ROLE \"{monitor_user}\" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {monitor}"
                    ),
                    format!("GRANT pg_monitor TO \"{monitor_user}\""),
                ] {
                    sqlx::query(sqlx::AssertSqlSafe(statement.as_str()))
                        .execute(&mut **c)
                        .await
                        .map_err(DatabaseError::from)?;
                }
            }
        }
        Ok(())
    }
    pub(crate) async fn connect_internal(
        engine: Engine,
        target: &Target,
        username: &str,
        password: &Password,
        database: Option<&str>,
    ) -> Result<Self, DatabaseError> {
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
                    if let Some(database) = database {
                        options = options.database(database);
                    }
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
                        .database(database.unwrap_or("postgres"))
                        .application_name("syscraft-agent-database")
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
    pub async fn connect_database(
        engine: Engine,
        target: &Target,
        username: &str,
        password: &Password,
        database: &crate::validation::Identifier,
    ) -> Result<Self, DatabaseError> {
        if !username.starts_with("syscraft_provision_")
            || username.len() > 63
            || !username
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(DatabaseError::Protected);
        }
        Self::connect_internal(engine, target, username, password, Some(database.as_str())).await
    }
    pub async fn verify_restored_database(
        engine: Engine,
        target: &Target,
        username: &crate::validation::Identifier,
        password: &Password,
        database: &crate::validation::Identifier,
    ) -> Result<Vec<(String, i64)>, DatabaseError> {
        let mut client = Self::connect_internal(
            engine,
            target,
            username.as_str(),
            password,
            Some(database.as_str()),
        )
        .await?;
        client.restore_signature().await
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
        for user in [
            "root",
            "postgres",
            "syscraft_control",
            "syscraft_cluster_admin",
        ] {
            assert!(matches!(
                Client::connect(Engine::Postgres, &target, user, &password).await,
                Err(DatabaseError::Protected)
            ));
        }
    }
}
