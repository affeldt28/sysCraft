use serde::{Deserialize, Serialize};
use std::fmt;
use zeroize::Zeroize;

#[derive(Clone, Deserialize, Serialize)]
#[serde(transparent)]
pub struct Secret(pub String);
impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}
impl Drop for Secret {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Destination {
    Local,
    S3 {
        endpoint: String,
        bucket: String,
        region: String,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Repository {
    pub id: String,
    pub destination: Destination,
    pub password: Secret,
    pub access_key: Option<Secret>,
    pub secret_key: Option<Secret>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub timeout_seconds: u64,
    pub temporary_bytes: u64,
    pub upload_kib: u32,
    pub download_kib: u32,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            timeout_seconds: 480,
            temporary_bytes: 10 * 1024 * 1024 * 1024,
            upload_kib: 0,
            download_kib: 0,
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Snapshot {
    pub id: String,
    pub time: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub paths: Vec<String>,
}
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Retention {
    pub last: u32,
    pub hourly: u32,
    pub daily: u32,
    pub weekly: u32,
    pub monthly: u32,
    pub yearly: u32,
}
impl Retention {
    pub fn validate(&self) -> bool {
        let counts = [
            self.last,
            self.hourly,
            self.daily,
            self.weekly,
            self.monthly,
            self.yearly,
        ];
        counts.iter().any(|n| *n > 0) && counts.iter().all(|n| *n <= 10000)
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub format: u8,
    pub resource_type: String,
    pub resource_id: String,
    pub server_identity: String,
    pub engine_version: Option<String>,
    pub consistency: String,
    pub agent_version: String,
    pub created_at: u64,
    pub files: Vec<String>,
    pub metadata: serde_json::Value,
}

/// Non-secret cleanup intent survives agent restarts. It never authorizes adoption of unknown objects.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct RecoveryState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retention_survivors: Option<Vec<String>>,
    #[serde(default)]
    pub volume_exchange: Option<VolumeExchange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_volume_copy_started: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub postgres_exchange: Option<PostgresExchange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maria_exchange: Option<MariaExchange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wordpress_exchange: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wordpress_maintenance: Option<WordpressMaintenance>,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub stopping: Option<String>,
    #[serde(default)]
    pub report_reconciliation: bool,
    pub stopped: Vec<crate::operations::Owned>,
    pub helpers: Vec<crate::operations::Owned>,
    pub readers: std::collections::BTreeMap<String, (String, String)>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WordpressMaintenance {
    pub application: crate::operations::Owned,
    pub timestamp: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct VolumeExchange {
    pub original: (u64, u64),
    pub restored: (u64, u64),
    pub verified_files: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct PostgresExchange {
    pub original_oid: i64,
    pub staged_oid: i64,
    pub verified_tables: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct MariaExchange {
    pub rollback: String,
    pub original_tables: std::collections::BTreeMap<String, u64>,
    pub staged_tables: std::collections::BTreeMap<String, u64>,
    pub verified_tables: usize,
}
