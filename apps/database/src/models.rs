use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct MariaSchemaObjects {
    pub tables: i64,
    pub views: i64,
    pub triggers: i64,
    pub routines: i64,
    pub events: i64,
}
impl MariaSchemaObjects {
    pub fn requires_logical_cutover(&self) -> bool {
        self.views != 0 || self.triggers != 0 || self.routines != 0 || self.events != 0
    }
}

/// The catalog layout corresponding to a recorded PostgreSQL cutover.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PostgresCutoverState {
    Prepared,
    Committed,
    Diverged,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    Mariadb,
    Postgres,
}
impl Engine {
    pub fn port(self) -> u16 {
        match self {
            Self::Mariadb => 3306,
            Self::Postgres => 5432,
        }
    }
    pub fn supports_version(self, version: &str) -> bool {
        match self {
            Self::Mariadb => version == "11.8",
            Self::Postgres => version == "18",
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InstanceConfiguration {
    pub engine: Engine,
    pub version: String,
    pub cpu_cores: f64,
    pub memory_mib: u32,
    pub max_connections: u32,
}
impl InstanceConfiguration {
    pub fn validate(&self) -> Result<(), crate::DatabaseError> {
        if !self.engine.supports_version(&self.version)
            || !self.cpu_cores.is_finite()
            || !(0.1..=32.).contains(&self.cpu_cores)
            || !(256..=65536).contains(&self.memory_mib)
            || !(10..=1000).contains(&self.max_connections)
            || self.max_connections > self.memory_mib / 4
        {
            return Err(crate::DatabaseError::Validation);
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MariaPrivilege {
    Select,
    Insert,
    Update,
    Delete,
    Create,
    Alter,
    Index,
    Drop,
    Execute,
    Trigger,
    ShowView,
    CreateView,
    CreateRoutine,
    AlterRoutine,
    Event,
    CreateTemporaryTables,
    LockTables,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PgDatabasePrivilege {
    Connect,
    Create,
    Temporary,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PgSchemaPrivilege {
    Usage,
    Create,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PgTablePrivilege {
    Select,
    Insert,
    Update,
    Delete,
    Truncate,
    References,
    Trigger,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PgSequencePrivilege {
    Usage,
    Select,
    Update,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "engine", rename_all = "snake_case", deny_unknown_fields)]
pub enum Permissions {
    Mariadb {
        privileges: Vec<MariaPrivilege>,
    },
    Postgres {
        database_privileges: Vec<PgDatabasePrivilege>,
        schema_privileges: Vec<PgSchemaPrivilege>,
        table_privileges: Vec<PgTablePrivilege>,
        sequence_privileges: Vec<PgSequencePrivilege>,
        routine_execute: bool,
        future_objects: bool,
        database_owner: bool,
    },
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionPreset {
    ReadOnly,
    ReadWrite,
    ApplicationOwner,
}
impl Permissions {
    pub fn preset(engine: Engine, preset: PermissionPreset) -> Self {
        let owner = matches!(preset, PermissionPreset::ApplicationOwner);
        let write = !matches!(preset, PermissionPreset::ReadOnly);
        match engine {
            Engine::Mariadb => {
                use MariaPrivilege::*;
                Self::Mariadb {
                    privileges: if owner {
                        vec![
                            Select,
                            Insert,
                            Update,
                            Delete,
                            Create,
                            Alter,
                            Index,
                            Drop,
                            Execute,
                            Trigger,
                            ShowView,
                            CreateView,
                            CreateRoutine,
                            AlterRoutine,
                            Event,
                            CreateTemporaryTables,
                            LockTables,
                        ]
                    } else if write {
                        vec![Select, ShowView, Insert, Update, Delete]
                    } else {
                        vec![Select, ShowView]
                    },
                }
            }
            Engine::Postgres => Self::Postgres {
                database_privileges: if owner {
                    vec![
                        PgDatabasePrivilege::Connect,
                        PgDatabasePrivilege::Create,
                        PgDatabasePrivilege::Temporary,
                    ]
                } else {
                    vec![PgDatabasePrivilege::Connect]
                },
                schema_privileges: if owner {
                    vec![PgSchemaPrivilege::Usage, PgSchemaPrivilege::Create]
                } else {
                    vec![PgSchemaPrivilege::Usage]
                },
                table_privileges: if owner {
                    vec![
                        PgTablePrivilege::Select,
                        PgTablePrivilege::Insert,
                        PgTablePrivilege::Update,
                        PgTablePrivilege::Delete,
                        PgTablePrivilege::Truncate,
                        PgTablePrivilege::References,
                        PgTablePrivilege::Trigger,
                    ]
                } else if write {
                    vec![
                        PgTablePrivilege::Select,
                        PgTablePrivilege::Insert,
                        PgTablePrivilege::Update,
                        PgTablePrivilege::Delete,
                    ]
                } else {
                    vec![PgTablePrivilege::Select]
                },
                sequence_privileges: if owner {
                    vec![
                        PgSequencePrivilege::Usage,
                        PgSequencePrivilege::Select,
                        PgSequencePrivilege::Update,
                    ]
                } else if write {
                    vec![PgSequencePrivilege::Usage, PgSequencePrivilege::Select]
                } else {
                    vec![PgSequencePrivilege::Select]
                },
                routine_execute: owner,
                future_objects: true,
                database_owner: owner,
            },
        }
    }
}
#[derive(Debug, Serialize)]
pub struct Health {
    pub engine: Engine,
    pub authenticated: bool,
    pub version: String,
    pub sampled_at_unix_seconds: u64,
}

impl MariaPrivilege {
    pub fn sql(&self) -> &'static str {
        match self {
            Self::Select => "SELECT",
            Self::Insert => "INSERT",
            Self::Update => "UPDATE",
            Self::Delete => "DELETE",
            Self::Create => "CREATE",
            Self::Alter => "ALTER",
            Self::Index => "INDEX",
            Self::Drop => "DROP",
            Self::Execute => "EXECUTE",
            Self::Trigger => "TRIGGER",
            Self::ShowView => "SHOW VIEW",
            Self::CreateView => "CREATE VIEW",
            Self::CreateRoutine => "CREATE ROUTINE",
            Self::AlterRoutine => "ALTER ROUTINE",
            Self::Event => "EVENT",
            Self::CreateTemporaryTables => "CREATE TEMPORARY TABLES",
            Self::LockTables => "LOCK TABLES",
        }
    }
}
impl Permissions {
    pub fn validate(&self) -> Result<(), crate::DatabaseError> {
        fn unique<T: PartialEq>(values: &[T], max: usize) -> bool {
            values.len() <= max
                && values
                    .iter()
                    .enumerate()
                    .all(|(i, v)| !values[..i].contains(v))
        }
        let valid = match self {
            Self::Mariadb { privileges } => unique(privileges, 17),
            Self::Postgres {
                database_privileges,
                schema_privileges,
                table_privileges,
                sequence_privileges,
                ..
            } => {
                unique(database_privileges, 3)
                    && unique(schema_privileges, 2)
                    && unique(table_privileges, 7)
                    && unique(sequence_privileges, 3)
            }
        };
        if valid {
            Ok(())
        } else {
            Err(crate::DatabaseError::Validation)
        }
    }
}

impl Permissions {
    pub fn is_empty(&self) -> bool {
        match self {
            Self::Mariadb { privileges } => privileges.is_empty(),
            Self::Postgres {
                database_privileges,
                schema_privileges,
                table_privileges,
                sequence_privileges,
                routine_execute,
                database_owner,
                ..
            } => {
                !database_owner
                    && database_privileges.is_empty()
                    && schema_privileges.is_empty()
                    && table_privileges.is_empty()
                    && sequence_privileges.is_empty()
                    && !routine_execute
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn permission_presets_keep_engine_specific_scope_and_do_not_offer_admin_privileges() {
        for engine in [Engine::Mariadb, Engine::Postgres] {
            for preset in [
                PermissionPreset::ReadOnly,
                PermissionPreset::ReadWrite,
                PermissionPreset::ApplicationOwner,
            ] {
                let policy = Permissions::preset(engine, preset);
                assert!(policy.validate().is_ok());
                let value = serde_json::to_string(&policy).unwrap();
                assert!(!value.contains("SUPER"));
                assert!(!value.contains("GRANT_OPTION"));
                assert!(serde_json::from_str::<Permissions>(&value).is_ok());
            }
        }
        assert!(
            serde_json::from_str::<Permissions>(r#"{"engine":"mariadb","privileges":["SUPER"]}"#)
                .is_err()
        );
        assert!(
            Permissions::Mariadb {
                privileges: vec![MariaPrivilege::Select, MariaPrivilege::Select]
            }
            .validate()
            .is_err()
        );
        assert_eq!(MariaPrivilege::ShowView.sql(), "SHOW VIEW");
        assert_eq!(
            MariaPrivilege::CreateTemporaryTables.sql(),
            "CREATE TEMPORARY TABLES"
        );
        if let Permissions::Postgres {
            table_privileges,
            schema_privileges,
            database_owner,
            ..
        } = Permissions::preset(Engine::Postgres, PermissionPreset::ReadOnly)
        {
            assert_eq!(table_privileges, vec![PgTablePrivilege::Select]);
            assert_eq!(schema_privileges, vec![PgSchemaPrivilege::Usage]);
            assert!(!database_owner);
        } else {
            panic!("engine policy mismatch");
        }
    }
    #[test]
    fn instance_settings_reject_engine_mismatch_and_overcommitted_connection_limits() {
        let mut config = InstanceConfiguration {
            engine: Engine::Postgres,
            version: "18".into(),
            cpu_cores: 1.,
            memory_mib: 512,
            max_connections: 50,
        };
        assert!(config.validate().is_ok());
        config.version = "11.8".into();
        assert!(config.validate().is_err());
        config.version = "18".into();
        config.max_connections = 500;
        assert!(config.validate().is_err());
    }
}
