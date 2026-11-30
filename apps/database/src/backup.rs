//! Temporary, database-scoped readers for approved logical backup tools.
use crate::{
    DatabaseError, client::Client, credentials::Password, models::Engine, validation::Identifier,
};
use sqlx::Row;
impl Client {
    pub async fn verify_disabled_events(
        &mut self,
        database: &Identifier,
        expected: bool,
    ) -> Result<bool, DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let (total, enabled): (i64, i64) = sqlx::query_as(
            "SELECT count(*), count(CASE WHEN STATUS <> 'DISABLED' THEN 1 END) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?",
        )
        .bind(database.as_str())
        .fetch_one(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        Ok(expected == (total > 0) && enabled == 0)
    }

    pub async fn backup_capabilities(
        &mut self,
        name: &Identifier,
    ) -> Result<(bool, bool), DatabaseError> {
        match self {
            Self::Mariadb(c) => {
                let row=sqlx::query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB'").bind(name.as_str()).fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
                let non_transactional: i64 =
                    row.try_get("n").map_err(|_| DatabaseError::Unavailable)?;
                if non_transactional > 0 {
                    return Err(DatabaseError::Conflict);
                }
                let routines: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=?",
                )
                .bind(name.as_str())
                .fetch_one(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
                let events: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=?",
                )
                .bind(name.as_str())
                .fetch_one(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
                Ok((routines > 0, events > 0))
            }
            Self::Postgres(_) => Ok((true, false)),
        }
    }
    pub async fn grant_backup_reader(
        &mut self,
        database: &Identifier,
        reader: &Identifier,
        owner: Option<&Identifier>,
        routines: bool,
        events: bool,
    ) -> Result<(), DatabaseError> {
        match self.engine() {
            Engine::Mariadb => {
                self.execute_validated(&format!(
                    "GRANT SELECT, SHOW VIEW, TRIGGER{}{} ON {}.* TO '{}'@'%'",
                    if events { ", EVENT" } else { "" },
                    if routines {
                        ", SHOW CREATE ROUTINE"
                    } else {
                        ""
                    },
                    database.maria_grant_scope(),
                    reader.as_str()
                ))
                .await?;
                Ok(())
            }
            Engine::Postgres => {
                let owner = owner
                    .ok_or(DatabaseError::Validation)?
                    .quoted(Engine::Postgres);
                let user = reader.quoted(Engine::Postgres);
                self.execute_validated(&format!("SET ROLE {owner}")).await?;
                let result = async {
                    self.execute_validated(&format!(
                        "GRANT CONNECT ON DATABASE {} TO {user}",
                        database.quoted(Engine::Postgres)
                    ))
                    .await?;
                    self.execute_validated(&format!("GRANT USAGE ON SCHEMA public TO {user}"))
                        .await?;
                    self.execute_validated(&format!(
                        "GRANT SELECT ON ALL TABLES IN SCHEMA public TO {user}"
                    ))
                    .await?;
                    self.execute_validated(&format!(
                        "GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO {user}"
                    ))
                    .await
                }
                .await;
                self.execute_validated("RESET ROLE").await?;
                result
            }
        }
    }
    pub async fn revoke_backup_reader(
        &mut self,
        database: &Identifier,
        reader: &Identifier,
        owner: Option<&Identifier>,
    ) -> Result<(), DatabaseError> {
        if self.engine() != Engine::Postgres {
            return Ok(());
        }
        let owner = owner
            .ok_or(DatabaseError::Validation)?
            .quoted(Engine::Postgres);
        let user = reader.quoted(Engine::Postgres);
        self.execute_validated(&format!("SET ROLE {owner}")).await?;
        let result = async {
            self.execute_validated(&format!(
                "REVOKE ALL ON DATABASE {} FROM {user}",
                database.quoted(Engine::Postgres)
            ))
            .await?;
            self.execute_validated(&format!("REVOKE ALL ON SCHEMA public FROM {user}"))
                .await?;
            self.execute_validated(&format!(
                "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {user}"
            ))
            .await?;
            self.execute_validated(&format!(
                "REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM {user}"
            ))
            .await
        }
        .await;
        self.execute_validated("RESET ROLE").await?;
        result
    }
    pub async fn restore_signature(&mut self) -> Result<Vec<(String, i64)>, DatabaseError> {
        let mut result = Vec::new();
        match self {
            Self::Mariadb(c) => {
                let rows=sqlx::query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME").fetch_all(&mut **c).await.map_err(DatabaseError::from)?;
                if rows.len() > 10000 {
                    return Err(DatabaseError::Validation);
                }
                for row in rows {
                    let table: String = row
                        .try_get("TABLE_NAME")
                        .map_err(|_| DatabaseError::Unavailable)?;
                    // This identifier comes from the catalog; quote all characters using the engine escape.
                    let sql = format!("SELECT COUNT(*) FROM `{}`", table.replace('`', "``"));
                    let n: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                        .fetch_one(&mut **c)
                        .await
                        .map_err(DatabaseError::from)?;
                    result.push((table, n));
                }
            }
            Self::Postgres(c) => {
                let rows = sqlx::query(
                    "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
                )
                .fetch_all(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
                if rows.len() > 10000 {
                    return Err(DatabaseError::Validation);
                }
                for row in rows {
                    let table: String = row
                        .try_get("tablename")
                        .map_err(|_| DatabaseError::Unavailable)?;
                    let sql = format!(
                        "SELECT COUNT(*) FROM public.\"{}\"",
                        table.replace('"', "\"\"")
                    );
                    let n: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                        .fetch_one(&mut **c)
                        .await
                        .map_err(DatabaseError::from)?;
                    result.push((table, n));
                }
            }
        }
        Ok(result)
    }
    pub async fn create_backup_reader(
        &mut self,
        reader: &Identifier,
        password: &Password,
    ) -> Result<(), DatabaseError> {
        if !reader.as_str().starts_with("backup_") {
            return Err(DatabaseError::Validation);
        }
        self.create_user(
            reader,
            if self.engine() == Engine::Mariadb {
                Some("%")
            } else {
                None
            },
            true,
            password,
        )
        .await
    }
}
