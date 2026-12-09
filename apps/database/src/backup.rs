//! Temporary, database-scoped readers for approved logical backup tools.
use crate::{
    DatabaseError,
    client::Client,
    credentials::Password,
    models::{Engine, MariaSchemaObjects, Permissions, PostgresCutoverState},
    validation::Identifier,
};
use sqlx::{Connection, Row};
impl Client {
    /// Detect sessions authenticated as the application, including sessions
    /// that can issue qualified queries while using another default schema.
    pub async fn maria_account_has_sessions(
        &mut self,
        account: &Identifier,
    ) -> Result<bool, DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let (observable, connected): (bool, bool) = sqlx::query_as(
            "SELECT
                EXISTS(SELECT 1 FROM information_schema.USER_PRIVILEGES
                  WHERE PRIVILEGE_TYPE = 'PROCESS' AND GRANTEE = CONCAT(
                    QUOTE(SUBSTRING_INDEX(CURRENT_USER(), '@', 1)), '@',
                    QUOTE(SUBSTRING_INDEX(CURRENT_USER(), '@', -1))
                  )),
                EXISTS(SELECT 1 FROM information_schema.PROCESSLIST WHERE USER = ?)",
        )
        .bind(account.as_str())
        .fetch_one(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        if !observable {
            return Err(DatabaseError::Permission);
        }
        Ok(connected)
    }

    pub async fn maria_schema_objects(
        &mut self,
        database: &Identifier,
    ) -> Result<MariaSchemaObjects, DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let (tables, views, triggers, routines, events) = sqlx::query_as(
            "SELECT
                (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'),
                (SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ?),
                (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?),
                (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?),
                (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?)",
        )
        .bind(database.as_str())
        .bind(database.as_str())
        .bind(database.as_str())
        .bind(database.as_str())
        .bind(database.as_str())
        .fetch_one(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        Ok(MariaSchemaObjects {
            tables,
            views,
            triggers,
            routines,
            events,
        })
    }

    pub async fn maria_empty_schema(
        &mut self,
        database: &Identifier,
    ) -> Result<bool, DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        sqlx::query_scalar(
            "SELECT NOT (
                EXISTS(SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?)
                OR EXISTS(SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?)
                OR EXISTS(SELECT 1 FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?)
            )",
        )
        .bind(database.as_str())
        .bind(database.as_str())
        .bind(database.as_str())
        .fetch_one(&mut **connection)
        .await
        .map_err(DatabaseError::from)
    }

    /// Read native InnoDB table identities for MariaDB cutover recovery.
    /// The caller connects with the managed monitor's PROCESS privilege.
    pub async fn maria_table_identities(
        &mut self,
        database: &Identifier,
    ) -> Result<std::collections::BTreeMap<String, u64>, DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let rows: Vec<(String, u64)> = sqlx::query_as(
            "SELECT SUBSTRING(NAME, CHAR_LENGTH(?) + 2), TABLE_ID
             FROM information_schema.INNODB_SYS_TABLES
             WHERE LEFT(NAME, CHAR_LENGTH(?) + 1) = CONCAT(?, '/') LIMIT 10001",
        )
        .bind(database.as_str())
        .bind(database.as_str())
        .bind(database.as_str())
        .fetch_all(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        if rows.len() > 10000 {
            return Err(DatabaseError::Conflict);
        }
        Ok(rows.into_iter().collect())
    }

    /// Swap independently staged InnoDB tables and retain the original tables.
    /// Schemas containing non-table objects need a logical cutover.
    pub async fn exchange_maria_tables(
        &mut self,
        monitor: &mut Self,
        live: &Identifier,
        staged: &Identifier,
        rollback: &Identifier,
    ) -> Result<(), DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        if live == staged || live == rollback || staged == rollback {
            return Err(DatabaseError::Validation);
        }
        let Self::Mariadb(observer) = monitor else {
            return Err(DatabaseError::EngineMismatch);
        };
        let can_observe: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM information_schema.USER_PRIVILEGES
             WHERE PRIVILEGE_TYPE = 'PROCESS' AND GRANTEE = CONCAT(
               QUOTE(SUBSTRING_INDEX(CURRENT_USER(), '@', 1)), '@',
               QUOTE(SUBSTRING_INDEX(CURRENT_USER(), '@', -1))
             ))",
        )
        .fetch_one(&mut **observer)
        .await
        .map_err(DatabaseError::from)?;
        if !can_observe {
            return Err(DatabaseError::Permission);
        }
        let mut moves = Vec::new();
        for (database, destination) in [
            (rollback, None),
            (live, Some(rollback)),
            (staged, Some(live)),
        ] {
            let schema_exists: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?)",
            )
            .bind(database.as_str())
            .fetch_one(&mut **connection)
            .await
            .map_err(DatabaseError::from)?;
            if !schema_exists {
                return Err(DatabaseError::NotFound);
            }
            let (total, incompatible): (i64, i64) = sqlx::query_as(
                "SELECT COUNT(*), COUNT(CASE WHEN TABLE_TYPE <> 'BASE TABLE' OR ENGINE <> 'InnoDB' THEN 1 END)
                 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
            )
            .bind(database.as_str())
            .fetch_one(&mut **connection)
            .await
            .map_err(DatabaseError::from)?;
            let dependent: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?)
                     OR EXISTS(SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?)
                     OR EXISTS(SELECT 1 FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?)
                     OR EXISTS(SELECT 1 FROM information_schema.KEY_COLUMN_USAGE
                               WHERE REFERENCED_TABLE_NAME IS NOT NULL
                                 AND TABLE_SCHEMA <> REFERENCED_TABLE_SCHEMA
                                 AND (TABLE_SCHEMA = ? OR REFERENCED_TABLE_SCHEMA = ?))",
            )
            .bind(database.as_str())
            .bind(database.as_str())
            .bind(database.as_str())
            .bind(database.as_str())
            .bind(database.as_str())
            .fetch_one(&mut **connection)
            .await
            .map_err(DatabaseError::from)?;
            if dependent
                || incompatible != 0
                || total > 1000
                || (destination.is_none() && total != 0)
            {
                return Err(DatabaseError::Conflict);
            }
            if let Some(destination) = destination {
                let tables: Vec<String> = sqlx::query_scalar(
                    "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME LIMIT 1001",
                )
                .bind(database.as_str())
                .fetch_all(&mut **connection)
                .await
                .map_err(DatabaseError::from)?;
                if tables.len() > 1000 || tables.len() as i64 != total {
                    return Err(DatabaseError::Conflict);
                }
                for table in tables {
                    let quoted = table.replace('`', "``");
                    let wait = if moves.is_empty() { " NOWAIT" } else { "" };
                    moves.push(format!(
                        "{}.`{quoted}`{wait} TO {}.`{quoted}`",
                        database.quoted(Engine::Mariadb),
                        destination.quoted(Engine::Mariadb),
                    ));
                }
            }
        }
        if moves.is_empty() {
            return Ok(());
        }
        let busy: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM information_schema.PROCESSLIST WHERE DB IN (?, ?, ?))",
        )
        .bind(live.as_str())
        .bind(staged.as_str())
        .bind(rollback.as_str())
        .fetch_one(&mut **observer)
        .await
        .map_err(DatabaseError::from)?;
        if busy {
            return Err(DatabaseError::Conflict);
        }
        self.execute_validated(&format!("RENAME TABLE {}", moves.join(", ")))
            .await
    }

    pub async fn verify_maria_restore_scope(
        &mut self,
        database: &Identifier,
        account: &Identifier,
        policy: &Permissions,
    ) -> Result<bool, DatabaseError> {
        let Self::Mariadb(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let Permissions::Mariadb { privileges } = policy else {
            return Err(DatabaseError::EngineMismatch);
        };
        let schema: Option<(String, String)> = sqlx::query_as(
            "SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME
             FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
        )
        .bind(database.as_str())
        .fetch_optional(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        let Some((charset, collation)) = schema else {
            return Ok(false);
        };
        let actual = self
            .maria_effective_permissions(database, account, "%")
            .await?;
        Ok(charset == "utf8mb4"
            && collation == "utf8mb4_unicode_ci"
            && actual.len() == privileges.len()
            && privileges
                .iter()
                .all(|privilege| actual.iter().any(|grant| grant == privilege.sql())))
    }

    /// Transfer a verified staging database and its objects to the live role.
    /// The caller connects to the staging database via the managed provisioner.
    pub async fn prepare_postgres_cutover_owner(
        &mut self,
        staging_oid: i64,
        staging_owner: &Identifier,
        live_owner: &Identifier,
    ) -> Result<(), DatabaseError> {
        let Self::Postgres(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        if staging_oid <= 0
            || !staging_owner.as_str().starts_with("restore_")
            || staging_owner.as_str() == live_owner.as_str()
        {
            return Err(DatabaseError::Validation);
        }
        let mut transaction = connection.begin().await.map_err(DatabaseError::from)?;
        sqlx::query("SET LOCAL search_path = pg_catalog, pg_temp")
            .execute(&mut *transaction)
            .await
            .map_err(DatabaseError::from)?;
        let scoped: bool = sqlx::query_scalar(
            "SELECT EXISTS (
                SELECT 1 FROM pg_database AS db
                JOIN pg_roles AS owner ON owner.oid = db.datdba
                WHERE db.datname = current_database() AND db.oid::bigint = $1
                  AND NOT db.datistemplate AND db.datallowconn AND owner.rolname = $2
                  AND NOT EXISTS (
                    SELECT 1 FROM pg_shdepend AS dependency
                    WHERE dependency.refclassid = 'pg_authid'::regclass
                      AND dependency.refobjid = owner.oid
                      AND dependency.dbid = 0
                      AND (dependency.classid <> 'pg_database'::regclass OR dependency.objid <> db.oid)
                  )
            )",
        )
        .bind(staging_oid)
        .bind(staging_owner.as_str())
        .fetch_one(&mut *transaction)
        .await
        .map_err(DatabaseError::from)?;
        if !scoped {
            return Err(DatabaseError::Protected);
        }
        let source = staging_owner.quoted(Engine::Postgres);
        let destination = live_owner.quoted(Engine::Postgres);
        // After reassignment, remove the staging role's grants and default ACLs
        // in this database before promoting it.
        for statement in [
            format!("REASSIGN OWNED BY {source} TO {destination}"),
            format!("DROP OWNED BY {source} RESTRICT"),
        ] {
            sqlx::query(sqlx::AssertSqlSafe(statement.as_str()))
                .execute(&mut *transaction)
                .await
                .map_err(DatabaseError::from)?;
        }
        transaction.commit().await.map_err(DatabaseError::from)
    }

    /// Atomically replace an idle database with a verified staging database.
    /// The original stays in the cluster under the supplied rollback name.
    pub async fn exchange_postgres_databases(
        &mut self,
        target: (&Identifier, i64),
        staging: (&Identifier, i64),
        rollback: &Identifier,
    ) -> Result<(), DatabaseError> {
        let Self::Postgres(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let [(target_name, target_oid), (staging_name, staging_oid)] = [target, staging];
        if target_name.as_str() == staging_name.as_str()
            || [target_name.as_str(), staging_name.as_str()].contains(&rollback.as_str())
            || target_oid <= 0
            || staging_oid <= 0
            || target_oid == staging_oid
        {
            return Err(DatabaseError::Validation);
        }
        let mut transaction = connection.begin().await.map_err(DatabaseError::from)?;
        for (database, oid) in [target, staging] {
            let actual: Option<i64> = sqlx::query_scalar(
                "SELECT oid::bigint FROM pg_database WHERE datname = $1 AND NOT datistemplate AND datallowconn",
            )
            .bind(database.as_str())
            .fetch_optional(&mut *transaction)
            .await
            .map_err(DatabaseError::from)?;
            if actual != Some(oid) {
                return Err(DatabaseError::Protected);
            }
        }
        let target_sql = target_name.quoted(Engine::Postgres);
        let staging_sql = staging_name.quoted(Engine::Postgres);
        let rollback_sql = rollback.quoted(Engine::Postgres);
        // PostgreSQL's rename takes the database lock and refuses live sessions.
        // Both renames share a transaction, including collision and lock failures.
        for statement in [
            format!("ALTER DATABASE {target_sql} RENAME TO {rollback_sql}"),
            format!("ALTER DATABASE {staging_sql} RENAME TO {target_sql}"),
        ] {
            sqlx::query(sqlx::AssertSqlSafe(statement.as_str()))
                .execute(&mut *transaction)
                .await
                .map_err(DatabaseError::from)?;
        }
        for (database, oid) in [(target_name, staging_oid), (rollback, target_oid)] {
            let actual: i64 =
                sqlx::query_scalar("SELECT oid::bigint FROM pg_database WHERE datname = $1")
                    .bind(database.as_str())
                    .fetch_one(&mut *transaction)
                    .await
                    .map_err(DatabaseError::from)?;
            if actual != oid {
                return Err(DatabaseError::Protected);
            }
        }
        transaction.commit().await.map_err(DatabaseError::from)
    }

    pub async fn postgres_database_oid(
        &mut self,
        name: &Identifier,
    ) -> Result<Option<i64>, DatabaseError> {
        let Self::Postgres(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        sqlx::query_scalar("SELECT oid::bigint FROM pg_database WHERE datname = $1")
            .bind(name.as_str())
            .fetch_optional(&mut **connection)
            .await
            .map_err(DatabaseError::from)
    }

    /// Resolve a live overwrite target only while its native owner and
    /// database-wide access agree with the managed application owner.
    pub async fn postgres_overwrite_target_oid(
        &mut self,
        database: &Identifier,
        owner: &Identifier,
    ) -> Result<i64, DatabaseError> {
        let Self::Postgres(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let oid = sqlx::query_scalar(
            "SELECT db.oid::bigint
             FROM pg_catalog.pg_database AS db
             JOIN pg_catalog.pg_roles AS role ON role.oid = db.datdba
             WHERE db.datname = $1 AND role.rolname = $2
               AND NOT db.datistemplate AND db.datallowconn
               AND NOT EXISTS (
                 SELECT 1 FROM pg_catalog.aclexplode(
                   coalesce(db.datacl, pg_catalog.acldefault('d', db.datdba))
                 ) AS access
                 WHERE access.grantee <> db.datdba
               )",
        )
        .bind(database.as_str())
        .bind(owner.as_str())
        .fetch_optional(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        oid.ok_or(DatabaseError::Conflict)
    }

    /// Read all three aliases in a single catalog snapshot after an interrupted cutover.
    pub async fn postgres_cutover_state(
        &mut self,
        target: (&Identifier, i64),
        staging: (&Identifier, i64),
        rollback: &Identifier,
    ) -> Result<PostgresCutoverState, DatabaseError> {
        let Self::Postgres(connection) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        if target.1 <= 0 || staging.1 <= 0 || target.1 == staging.1 {
            return Err(DatabaseError::Validation);
        }
        let (live, staged, retained): (Option<i64>, Option<i64>, Option<i64>) = sqlx::query_as(
            "SELECT max(oid::bigint) FILTER (WHERE datname = $1),
                    max(oid::bigint) FILTER (WHERE datname = $2),
                    max(oid::bigint) FILTER (WHERE datname = $3)
             FROM pg_catalog.pg_database WHERE datname IN ($1, $2, $3)",
        )
        .bind(target.0.as_str())
        .bind(staging.0.as_str())
        .bind(rollback.as_str())
        .fetch_one(&mut **connection)
        .await
        .map_err(DatabaseError::from)?;
        let aliases = (live, staged, retained);
        let state = if aliases == (Some(target.1), Some(staging.1), None) {
            PostgresCutoverState::Prepared
        } else if aliases == (Some(staging.1), None, Some(target.1)) {
            PostgresCutoverState::Committed
        } else {
            PostgresCutoverState::Diverged
        };
        Ok(state)
    }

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
