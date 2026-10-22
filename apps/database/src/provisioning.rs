//! Small engine-specific DDL surface. Callers must verify ownership before invoking mutation methods.
use crate::{
    DatabaseError,
    client::Client,
    credentials::Password,
    models::{Engine, Permissions},
    validation::{Identifier, account_host},
};
use serde::Serialize;
use sqlx::{AssertSqlSafe, Row};

fn password_literal(password: &Password) -> Result<String, DatabaseError> {
    let value = password.expose();
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(DatabaseError::Validation);
    }
    Ok(format!("'{value}'"))
}
fn account(user: &Identifier, host: &str, acknowledge: bool) -> Result<String, DatabaseError> {
    account_host(host, acknowledge)?;
    Ok(format!("'{}'@'{host}'", user.as_str()))
}
#[derive(Debug, Serialize)]
pub struct DatabaseInformation {
    pub name: String,
    pub bytes: i64,
    pub connections: i64,
}
impl Client {
    pub fn engine(&self) -> Engine {
        match self {
            Self::Mariadb(_) => Engine::Mariadb,
            Self::Postgres(_) => Engine::Postgres,
        }
    }
    pub async fn user_exists(
        &mut self,
        user: &Identifier,
        host: Option<&str>,
    ) -> Result<bool, DatabaseError> {
        match self {
            Self::Mariadb(c) => Ok(sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM mysql.user WHERE User=? AND Host=?",
            )
            .bind(user.as_str())
            .bind(host.ok_or(DatabaseError::Validation)?)
            .fetch_one(&mut **c)
            .await
            .map_err(DatabaseError::from)?
                > 0),
            Self::Postgres(c) => Ok(sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1)",
            )
            .bind(user.as_str())
            .fetch_one(&mut **c)
            .await
            .map_err(DatabaseError::from)?),
        }
    }
    pub async fn database_exists(&mut self, name: &Identifier) -> Result<bool, DatabaseError> {
        match self {
            Self::Mariadb(c) => Ok(sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?",
            )
            .bind(name.as_str())
            .fetch_one(&mut **c)
            .await
            .map_err(DatabaseError::from)?
                > 0),
            Self::Postgres(c) => Ok(sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=$1)",
            )
            .bind(name.as_str())
            .fetch_one(&mut **c)
            .await
            .map_err(DatabaseError::from)?),
        }
    }
    pub async fn create_user(
        &mut self,
        user: &Identifier,
        host: Option<&str>,
        acknowledge: bool,
        password: &Password,
    ) -> Result<(), DatabaseError> {
        let secret = password_literal(password)?;
        let statement = match self.engine() {
            Engine::Mariadb => format!(
                "CREATE USER {} IDENTIFIED BY {secret}",
                account(user, host.ok_or(DatabaseError::Validation)?, acknowledge)?
            ),
            Engine::Postgres => format!(
                "CREATE ROLE {} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD {secret}",
                user.quoted(Engine::Postgres)
            ),
        };
        if self.engine() == Engine::Postgres {
            self.execute_validated("SET createrole_self_grant = 'set, inherit'")
                .await?;
        }
        self.execute_validated(&statement).await?;
        Ok(())
    }
    pub async fn rotate_password(
        &mut self,
        user: &Identifier,
        host: Option<&str>,
        acknowledge: bool,
        password: &Password,
    ) -> Result<(), DatabaseError> {
        let secret = password_literal(password)?;
        let statement = match self.engine() {
            Engine::Mariadb => format!(
                "ALTER USER {} IDENTIFIED BY {secret}",
                account(user, host.ok_or(DatabaseError::Validation)?, acknowledge)?
            ),
            Engine::Postgres => format!(
                "ALTER ROLE {} PASSWORD {secret}",
                user.quoted(Engine::Postgres)
            ),
        };
        self.execute_validated(&statement).await
    }
    pub async fn delete_user(
        &mut self,
        user: &Identifier,
        host: Option<&str>,
        acknowledge: bool,
    ) -> Result<(), DatabaseError> {
        // No DROP OWNED / REASSIGN OWNED / CASCADE: dependencies must be resolved explicitly.
        let statement = match self.engine() {
            Engine::Mariadb => format!(
                "DROP USER {}",
                account(user, host.ok_or(DatabaseError::Validation)?, acknowledge)?
            ),
            Engine::Postgres => format!("DROP ROLE {}", user.quoted(Engine::Postgres)),
        };
        self.execute_validated(&statement).await
    }
    pub async fn create_database(
        &mut self,
        name: &Identifier,
        owner: Option<&Identifier>,
    ) -> Result<(), DatabaseError> {
        let engine = self.engine();
        let name = name.quoted(engine);
        let statement = match engine {
            Engine::Mariadb => {
                format!("CREATE DATABASE {name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci")
            }
            Engine::Postgres => format!(
                "CREATE DATABASE {name} OWNER {} ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8' TEMPLATE template0",
                owner.ok_or(DatabaseError::Validation)?.quoted(engine)
            ),
        };
        self.execute_validated(&statement).await?;
        if engine == Engine::Postgres {
            self.execute_validated(&format!("REVOKE ALL ON DATABASE {name} FROM PUBLIC"))
                .await?;
        }
        Ok(())
    }
    pub async fn delete_database(&mut self, name: &Identifier) -> Result<(), DatabaseError> {
        self.execute_validated(&format!("DROP DATABASE {}", name.quoted(self.engine())))
            .await
    }
    pub async fn database_information(
        &mut self,
        name: &Identifier,
    ) -> Result<DatabaseInformation, DatabaseError> {
        let (bytes, connections) = match self {
            Self::Mariadb(c) => {
                let bytes:i64=sqlx::query_scalar("SELECT CAST(COALESCE(SUM(DATA_LENGTH+INDEX_LENGTH),0) AS SIGNED) FROM information_schema.TABLES WHERE TABLE_SCHEMA=?").bind(name.as_str()).fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
                let connections: i64 = sqlx::query_scalar(
                    "SELECT count(*) FROM information_schema.PROCESSLIST WHERE DB=?",
                )
                .bind(name.as_str())
                .fetch_one(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
                (bytes, connections)
            }
            Self::Postgres(c) => {
                let row=sqlx::query("SELECT pg_database_size($1)::int8 AS bytes,(SELECT count(*) FROM pg_stat_activity WHERE datname=$1)::int8 AS connections").bind(name.as_str()).fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
                (
                    row.try_get("bytes").map_err(DatabaseError::from)?,
                    row.try_get("connections").map_err(DatabaseError::from)?,
                )
            }
        };
        Ok(DatabaseInformation {
            name: name.as_str().into(),
            bytes,
            connections,
        })
    }
    pub async fn maria_permissions(
        &mut self,
        name: &Identifier,
        user: &Identifier,
        host: &str,
        acknowledge: bool,
        policy: &Permissions,
    ) -> Result<(), DatabaseError> {
        policy.validate()?;
        let Permissions::Mariadb { privileges } = policy else {
            return Err(DatabaseError::EngineMismatch);
        };
        if self.engine() != Engine::Mariadb {
            return Err(DatabaseError::EngineMismatch);
        }
        let target = account(user, host, acknowledge)?;
        let database = name.maria_grant_scope();
        // Revoke only verified, supported privileges on this exact schema. REVOKE ALL
        // would demand privileges the deliberately restricted provisioner does not possess.
        let actual = self.maria_effective_permissions(name, user, host).await?;
        let Permissions::Mariadb {
            privileges: allowed,
        } = Permissions::preset(
            Engine::Mariadb,
            crate::models::PermissionPreset::ApplicationOwner,
        )
        else {
            return Err(DatabaseError::EngineMismatch);
        };
        if actual.iter().any(|v| !allowed.iter().any(|p| p.sql() == v)) {
            return Err(DatabaseError::Protected);
        }
        if !actual.is_empty() {
            self.execute_validated(&format!(
                "REVOKE {} ON {database}.* FROM {target}",
                actual.join(", ")
            ))
            .await?;
        }
        if !privileges.is_empty() {
            self.execute_validated(&format!(
                "GRANT {} ON {database}.* TO {target}",
                privileges
                    .iter()
                    .map(|p| p.sql())
                    .collect::<Vec<_>>()
                    .join(", ")
            ))
            .await?;
        }
        Ok(())
    }
    /// Internal only. Every caller constructs SQL from fixed syntax, validated identifiers,
    /// enum privileges and generated hex passwords. There is no arbitrary SQL agent action.
    pub(crate) async fn execute_validated(&mut self, statement: &str) -> Result<(), DatabaseError> {
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            match self {
                Self::Mariadb(c) => {
                    sqlx::query(AssertSqlSafe(statement))
                        .execute(&mut **c)
                        .await
                        .map_err(DatabaseError::from)?;
                }
                Self::Postgres(c) => {
                    sqlx::query(AssertSqlSafe(statement))
                        .execute(&mut **c)
                        .await
                        .map_err(DatabaseError::from)?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|_| DatabaseError::Timeout)?
    }
}

impl Client {
    pub async fn list_databases(&mut self) -> Result<Vec<String>, DatabaseError> {
        let names=match self{
   Self::Mariadb(c)=>sqlx::query_scalar("SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME LIMIT 10001").fetch_all(&mut **c).await.map_err(DatabaseError::from)?,
   Self::Postgres(c)=>sqlx::query_scalar("SELECT datname FROM pg_database ORDER BY datname LIMIT 10001").fetch_all(&mut **c).await.map_err(DatabaseError::from)?,
  };
        if names.len() > 10000 {
            return Err(DatabaseError::Unavailable);
        }
        Ok(names)
    }
    pub async fn maria_effective_permissions(
        &mut self,
        name: &Identifier,
        user: &Identifier,
        host: &str,
    ) -> Result<Vec<String>, DatabaseError> {
        account_host(host, host == "%")?;
        let Self::Mariadb(c) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        sqlx::query_scalar("SELECT PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE TABLE_SCHEMA=? AND GRANTEE=? ORDER BY PRIVILEGE_TYPE").bind(name.as_str().replace('_',"\\_")).bind(format!("'{}'@'{host}'",user.as_str())).fetch_all(&mut **c).await.map_err(DatabaseError::from)
    }
    pub async fn verify_password(
        engine: Engine,
        target: &crate::client::Target,
        user: &Identifier,
        password: &Password,
        database: Option<&Identifier>,
    ) -> Result<(), DatabaseError> {
        let mut connection = Self::connect_internal(
            engine,
            target,
            user.as_str(),
            password,
            database.map(Identifier::as_str),
        )
        .await?;
        match &mut connection {
            Self::Mariadb(c) => {
                sqlx::query("SELECT 1")
                    .execute(&mut **c)
                    .await
                    .map_err(DatabaseError::from)?;
            }
            Self::Postgres(c) => {
                sqlx::query("SELECT 1")
                    .execute(&mut **c)
                    .await
                    .map_err(DatabaseError::from)?;
            }
        }
        Ok(())
    }
}

impl Client {
    pub async fn list_users(&mut self) -> Result<Vec<String>, DatabaseError> {
        let names: Vec<String> = match self {
            Self::Mariadb(c) => sqlx::query_scalar(
                "SELECT CONCAT(User,'@',Host) FROM mysql.user ORDER BY User,Host LIMIT 10001",
            )
            .fetch_all(&mut **c)
            .await
            .map_err(DatabaseError::from)?,
            Self::Postgres(c) => sqlx::query_scalar(
                "SELECT rolname || '@' FROM pg_roles ORDER BY rolname LIMIT 10001",
            )
            .fetch_all(&mut **c)
            .await
            .map_err(DatabaseError::from)?,
        };
        if names.len() > 10000 {
            return Err(DatabaseError::Unavailable);
        }
        Ok(names)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ddl_passwords_and_accounts_have_a_closed_grammar() {
        assert!(
            password_literal(&Password::new("x' OR 1=1 password long enough".into()).unwrap())
                .is_err()
        );
        let user = Identifier::new(Engine::Mariadb, "app_user").unwrap();
        assert!(account(&user, "%", false).is_err());
        assert!(account(&user, "x'@'localhost", true).is_err());
        assert_eq!(
            account(&user, "localhost", false).unwrap(),
            "'app_user'@'localhost'"
        );
    }
}
