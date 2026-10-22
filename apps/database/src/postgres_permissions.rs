use crate::{DatabaseError, client::Client, models::*, validation::Identifier};
impl Client {
    /// This connection MUST target the selected managed database, not the administrative database.
    pub async fn postgres_permissions(
        &mut self,
        name: &Identifier,
        owner: &Identifier,
        user: &Identifier,
        policy: &Permissions,
    ) -> Result<(), DatabaseError> {
        policy.validate()?;
        let Permissions::Postgres {
            database_privileges,
            schema_privileges,
            table_privileges,
            sequence_privileges,
            routine_execute,
            future_objects,
            database_owner,
        } = policy
        else {
            return Err(DatabaseError::EngineMismatch);
        };
        if self.engine() != Engine::Postgres {
            return Err(DatabaseError::EngineMismatch);
        }
        if *database_owner != (owner == user) {
            return Err(DatabaseError::Protected);
        }
        let Client::Postgres(c) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let connected: String = sqlx::query_scalar("SELECT current_database()")
            .fetch_one(&mut **c)
            .await
            .map_err(DatabaseError::from)?;
        if connected != name.as_str() {
            return Err(DatabaseError::Protected);
        }
        let db = name.quoted(Engine::Postgres);
        let target = user.quoted(Engine::Postgres);
        let owner = owner.quoted(Engine::Postgres);
        // Owner can grant/revoke within its database. Role memberships never leak to application roles.
        self.execute_validated(&format!("SET ROLE {owner}")).await?;
        let result=async {
            self.execute_validated(&format!("REVOKE ALL ON DATABASE {db} FROM PUBLIC")).await?;
            self.execute_validated("REVOKE ALL ON SCHEMA public FROM PUBLIC").await?;
            self.execute_validated("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC").await?;
            self.execute_validated(&format!("ALTER DEFAULT PRIVILEGES FOR ROLE {owner} IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC")).await?;
            for object in [format!("DATABASE {db}"),"SCHEMA public".into(),"ALL TABLES IN SCHEMA public".into(),"ALL SEQUENCES IN SCHEMA public".into(),"ALL FUNCTIONS IN SCHEMA public".into()] {
                self.execute_validated(&format!("REVOKE ALL ON {object} FROM {target}")).await?;
            }
            for object in ["TABLES","SEQUENCES","FUNCTIONS"] {
                self.execute_validated(&format!("ALTER DEFAULT PRIVILEGES FOR ROLE {owner} IN SCHEMA public REVOKE ALL ON {object} FROM {target}")).await?;
            }
            let database=database_privileges.iter().map(|p|match p{PgDatabasePrivilege::Connect=>"CONNECT",PgDatabasePrivilege::Create=>"CREATE",PgDatabasePrivilege::Temporary=>"TEMPORARY"}).collect::<Vec<_>>().join(", ");
            let schema=schema_privileges.iter().map(|p|match p{PgSchemaPrivilege::Usage=>"USAGE",PgSchemaPrivilege::Create=>"CREATE"}).collect::<Vec<_>>().join(", ");
            let tables=table_privileges.iter().map(|p|match p{PgTablePrivilege::Select=>"SELECT",PgTablePrivilege::Insert=>"INSERT",PgTablePrivilege::Update=>"UPDATE",PgTablePrivilege::Delete=>"DELETE",PgTablePrivilege::Truncate=>"TRUNCATE",PgTablePrivilege::References=>"REFERENCES",PgTablePrivilege::Trigger=>"TRIGGER"}).collect::<Vec<_>>().join(", ");
            let sequences=sequence_privileges.iter().map(|p|match p{PgSequencePrivilege::Usage=>"USAGE",PgSequencePrivilege::Select=>"SELECT",PgSequencePrivilege::Update=>"UPDATE"}).collect::<Vec<_>>().join(", ");
            for (privileges,object) in [(&database,format!("DATABASE {db}")),(&schema,"SCHEMA public".into()),(&tables,"ALL TABLES IN SCHEMA public".into()),(&sequences,"ALL SEQUENCES IN SCHEMA public".into())] {
                if !privileges.is_empty(){self.execute_validated(&format!("GRANT {privileges} ON {object} TO {target}")).await?;}
            }
            if *routine_execute{self.execute_validated(&format!("GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO {target}")).await?;}
            if *future_objects{
                for (privileges,object) in [(&tables,"TABLES"),(&sequences,"SEQUENCES"),(&if *routine_execute{"EXECUTE".to_string()}else{String::new()},"FUNCTIONS")] {
                    if !privileges.is_empty(){self.execute_validated(&format!("ALTER DEFAULT PRIVILEGES FOR ROLE {owner} IN SCHEMA public GRANT {privileges} ON {object} TO {target}")).await?;}
                }
            }
            Ok(())
        }.await;
        // Do not pool connections with an elevated role after partial failure.
        let reset = self.execute_validated("RESET ROLE").await;
        result.and(reset)
    }
}

impl Client {
    pub async fn audit_postgres_permissions(
        &mut self,
        name: &Identifier,
        owner: &Identifier,
        user: &Identifier,
        policy: &Permissions,
    ) -> Result<bool, DatabaseError> {
        let Permissions::Postgres {
            database_privileges,
            schema_privileges,
            table_privileges,
            sequence_privileges,
            database_owner,
            ..
        } = policy
        else {
            return Err(DatabaseError::EngineMismatch);
        };
        let Client::Postgres(c) = self else {
            return Err(DatabaseError::EngineMismatch);
        };
        let connected: String = sqlx::query_scalar("SELECT current_database()")
            .fetch_one(&mut **c)
            .await
            .map_err(DatabaseError::from)?;
        if connected != name.as_str() {
            return Err(DatabaseError::Protected);
        }
        let actual_owner: String =
            sqlx::query_scalar("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=$1")
                .bind(name.as_str())
                .fetch_one(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
        if actual_owner != owner.as_str() || *database_owner != (owner == user) {
            return Ok(false);
        }
        for privilege in [
            PgDatabasePrivilege::Connect,
            PgDatabasePrivilege::Create,
            PgDatabasePrivilege::Temporary,
        ] {
            let sql = match privilege {
                PgDatabasePrivilege::Connect => "CONNECT",
                PgDatabasePrivilege::Create => "CREATE",
                PgDatabasePrivilege::Temporary => "TEMPORARY",
            };
            let actual: bool = sqlx::query_scalar("SELECT has_database_privilege($1,$2,$3)")
                .bind(user.as_str())
                .bind(name.as_str())
                .bind(sql)
                .fetch_one(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
            if actual != database_privileges.contains(&privilege) {
                return Ok(false);
            }
        }
        for privilege in [PgSchemaPrivilege::Usage, PgSchemaPrivilege::Create] {
            let sql = match privilege {
                PgSchemaPrivilege::Usage => "USAGE",
                PgSchemaPrivilege::Create => "CREATE",
            };
            let actual: bool = sqlx::query_scalar("SELECT has_schema_privilege($1,'public',$2)")
                .bind(user.as_str())
                .bind(sql)
                .fetch_one(&mut **c)
                .await
                .map_err(DatabaseError::from)?;
            if actual != schema_privileges.contains(&privilege) {
                return Ok(false);
            }
        }
        for privilege in [
            PgTablePrivilege::Select,
            PgTablePrivilege::Insert,
            PgTablePrivilege::Update,
            PgTablePrivilege::Delete,
            PgTablePrivilege::Truncate,
            PgTablePrivilege::References,
            PgTablePrivilege::Trigger,
        ] {
            let sql = match privilege {
                PgTablePrivilege::Select => "SELECT",
                PgTablePrivilege::Insert => "INSERT",
                PgTablePrivilege::Update => "UPDATE",
                PgTablePrivilege::Delete => "DELETE",
                PgTablePrivilege::Truncate => "TRUNCATE",
                PgTablePrivilege::References => "REFERENCES",
                PgTablePrivilege::Trigger => "TRIGGER",
            };
            let matches:bool=sqlx::query_scalar("SELECT COALESCE(bool_and(has_table_privilege($1,c.oid,$2)=$3),true) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')").bind(user.as_str()).bind(sql).bind(table_privileges.contains(&privilege)).fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
            if !matches {
                return Ok(false);
            }
        }
        for privilege in [
            PgSequencePrivilege::Usage,
            PgSequencePrivilege::Select,
            PgSequencePrivilege::Update,
        ] {
            let sql = match privilege {
                PgSequencePrivilege::Usage => "USAGE",
                PgSequencePrivilege::Select => "SELECT",
                PgSequencePrivilege::Update => "UPDATE",
            };
            let matches:bool=sqlx::query_scalar("SELECT COALESCE(bool_and(has_sequence_privilege($1,c.oid,$2)=$3),true) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='S'").bind(user.as_str()).bind(sql).bind(sequence_privileges.contains(&privilege)).fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
            if !matches {
                return Ok(false);
            }
        }
        Ok(true)
    }
}
