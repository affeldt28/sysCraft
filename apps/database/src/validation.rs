use crate::{DatabaseError, credentials::Password, models::Engine};

/// Deliberately narrower than the engine grammar: ASCII, no case folding or truncation surprises.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identifier(String);
impl Identifier {
    pub fn new(engine: Engine, value: &str) -> Result<Self, DatabaseError> {
        let max = match engine {
            Engine::Mariadb => 64,
            Engine::Postgres => 63,
        };
        if value.is_empty()
            || value.len() > max
            || !value.as_bytes()[0].is_ascii_lowercase()
            || !value
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(DatabaseError::Validation);
        }
        if [
            "root",
            "mysql",
            "information_schema",
            "performance_schema",
            "sys",
            "postgres",
            "template0",
            "template1",
            "syscraft",
            "syscraft_hosting",
        ]
        .contains(&value)
            || value.starts_with("pg_")
            || value.starts_with("syscraft_control")
            || value.starts_with("syscraft_cluster_")
            || value.starts_with("syscraft_provision_")
            || value.starts_with("syscraft_monitor_")
        {
            return Err(DatabaseError::Protected);
        }
        Ok(Self(value.into()))
    }
    /// GRANT treats underscores as wildcards even inside backticks. Escape the privilege pattern.
    pub fn maria_grant_scope(&self) -> String {
        format!("`{}`", self.0.replace('_', "\\_"))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
    pub fn quoted(&self, engine: Engine) -> String {
        match engine {
            Engine::Mariadb => format!("`{}`", self.0),
            Engine::Postgres => format!("\"{}\"", self.0),
        }
    }
}
/// MariaDB's account host is part of the identity, not interchangeable with a PostgreSQL role.
pub fn account_host(host: &str, acknowledge_wildcard: bool) -> Result<(), DatabaseError> {
    if host == "%" {
        return if acknowledge_wildcard {
            Ok(())
        } else {
            Err(DatabaseError::Validation)
        };
    }
    if host == "localhost" || host.parse::<std::net::IpAddr>().is_ok() {
        return Ok(());
    }
    if let Some((ip, mask)) = host.split_once('/') {
        let ip = ip
            .parse::<std::net::Ipv4Addr>()
            .map_err(|_| DatabaseError::Validation)?;
        let mask = mask
            .parse::<std::net::Ipv4Addr>()
            .map_err(|_| DatabaseError::Validation)?;
        let mask = u32::from(mask);
        let inverse = !mask;
        if mask != 0 && inverse & inverse.wrapping_add(1) == 0 && u32::from(ip) & inverse == 0 {
            return Ok(());
        }
    }
    Err(DatabaseError::Validation)
}
/// Generated passwords only: DDL does not uniformly accept bind parameters for password literals.
pub(crate) fn password_literal(password: &Password) -> Result<String, DatabaseError> {
    let value = password.expose();
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(DatabaseError::Validation);
    }
    Ok(format!("'{value}'"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifiers_reject_injection_system_objects_and_silent_truncation() {
        for engine in [Engine::Mariadb, Engine::Postgres] {
            for value in [
                "a;DROP DATABASE mysql",
                "a`b",
                "a\"b",
                "a.b",
                "A",
                "pg_app",
                "syscraft",
                "syscraft_control",
                "postgres",
                "mysql",
                "",
            ] {
                assert!(Identifier::new(engine, value).is_err(), "{value}");
            }
            let id = Identifier::new(engine, "application_1").unwrap();
            assert_eq!(
                id.quoted(engine),
                match engine {
                    Engine::Mariadb => "`application_1`",
                    Engine::Postgres => "\"application_1\"",
                }
            );
        }
        assert_eq!(
            Identifier::new(Engine::Mariadb, "app_data")
                .unwrap()
                .maria_grant_scope(),
            "`app\\_data`"
        );
        assert!(Identifier::new(Engine::Postgres, &"a".repeat(64)).is_err());
        assert!(Identifier::new(Engine::Mariadb, &"a".repeat(64)).is_ok());
    }
    #[test]
    fn mysql_host_scope_requires_explicit_wildcard_acknowledgement() {
        assert!(account_host("%", false).is_err());
        assert!(account_host("%", true).is_ok());
        assert!(account_host("172.20.0.0/255.255.0.0", false).is_ok());
        for host in [
            "172.20.%",
            "x' OR 1=1",
            "0.0.0.0/0.0.0.0",
            "172.20.0.0/255.0.255.0",
            "172.20.1.1/255.255.0.0",
        ] {
            assert!(account_host(host, false).is_err());
        }
    }
}
