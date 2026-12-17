//! Narrow, signed operation capabilities. No caller-supplied Engine API configuration.
use crate::error::ApiError;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};
use tokio::sync::Mutex;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub nano_cpus: i64,
    pub memory_bytes: i64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Port {
    pub host: u16,
    pub container: u16,
    pub protocol: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Mount {
    pub resource_id: String,
    pub destination: String,
    pub read_only: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ContainerConfig {
    pub name: String,
    pub image: String,
    pub command: Vec<String>,
    pub environment: BTreeMap<String, String>,
    pub ports: Vec<Port>,
    pub mounts: Vec<Mount>,
    pub networks: Vec<String>,
    pub restart_policy: String,
    pub limits: Limits,
    pub healthcheck: Vec<String>,
    pub labels: BTreeMap<String, String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    SecurityOperation {
        spec: Box<crate::security::management::Spec>,
    },
    BackupOperation {
        spec: Box<crate::backup::coordinator::Spec>,
    },
    DatabaseOperation {
        spec: Box<crate::databases::InstanceSpec>,
    },
    ProxyOperation {
        spec: Box<crate::proxy::ProxySpec>,
    },
    WebsiteOperation {
        spec: Box<crate::hosting::WebsiteSpec>,
    },
    GitDeployOperation {
        spec: Box<crate::git_deploy::GitDeploySpec>,
    },
    ContainerCreate {
        config: Box<ContainerConfig>,
    },
    ContainerStart,
    ContainerStop,
    ContainerRestart,
    ContainerDelete,
    ContainerResources {
        limits: Limits,
    },
    ImagePull {
        reference: String,
        credential_ref: Option<String>,
    },
    ImageDelete,
    VolumeCreate {
        name: String,
    },
    VolumeDelete,
    NetworkCreate {
        name: String,
    },
    NetworkDelete,
    NetworkConnect {
        container_resource_id: String,
    },
    NetworkDisconnect {
        container_resource_id: String,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Operation {
    pub id: String,
    pub resource_id: String,
    pub project_id: String,
    pub server_identity: String,
    pub docker_id: Option<String>,
    pub request: Action,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Owned {
    pub resource_id: String,
    pub project_id: String,
    pub server_identity: String,
    pub kind: String,
    pub docker_id: String,
    pub digest: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Receipt {
    #[serde(default)]
    pub operation_kind: Option<String>,
    pub id: String,
    pub resource_id: String,
    pub status: String,
    pub progress: u8,
    pub code: Option<String>,
    pub docker_id: Option<String>,
    pub digest: Option<String>,
    pub manual_intervention: bool,
    pub fingerprint: String,
    #[serde(default)]
    pub result: Option<serde_json::Value>,
}
#[derive(Default, Deserialize, Serialize)]
pub struct Journal {
    #[serde(default)]
    pub security_key_rotation: BTreeMap<String, String>,
    #[serde(default)]
    pub security_configuration_previous:
        BTreeMap<String, Option<crate::security::policy::Configuration>>,
    #[serde(default)]
    pub security_file_rollback: BTreeMap<String, BTreeMap<String, Option<String>>>,
    #[serde(default)]
    pub security_acquisition_rollback: BTreeMap<String, BTreeMap<String, Option<String>>>,
    #[serde(default)]
    pub security_proxy_rollback: BTreeMap<String, Owned>,
    #[serde(default)]
    pub security_configuration: BTreeMap<String, crate::security::policy::Configuration>,
    #[serde(default)]
    pub security_decisions: BTreeMap<String, crate::security::management::ManualDecision>,
    #[serde(default)]
    pub backup_recovery: BTreeMap<String, crate::backup::models::RecoveryState>,
    #[serde(default)]
    pub databases: BTreeMap<String, crate::databases::InstanceRecord>,
    #[serde(default)]
    pub websites: BTreeMap<String, crate::hosting::WebsiteRecord>,
    pub resources: BTreeMap<String, Owned>,
    pub operations: BTreeMap<String, Receipt>,
    #[serde(default)]
    pub operation_order: Vec<String>,
    #[serde(default)]
    pub agent_updates: Vec<crate::updater::AgentUpdateRecord>,
}
impl Journal {
    pub fn record_operation(&mut self, receipt: Receipt) {
        let id = receipt.id.clone();
        self.operations.insert(id.clone(), receipt);
        if !self.operation_order.iter().any(|existing| existing == &id) {
            self.operation_order.push(id);
        }
    }

    /// Retain all active, manual-intervention, or rollback-referenced operations,
    /// and cap historical terminal receipts to `max_terminal` newest entries.
    pub fn compact(&mut self, max_terminal: usize) {
        self.operation_order
            .retain(|id| self.operations.contains_key(id));
        for id in self.operations.keys() {
            if !self.operation_order.iter().any(|existing| existing == id) {
                self.operation_order.push(id.clone());
            }
        }
        let mut terminal_ids = Vec::new();
        for id in &self.operation_order {
            let Some(receipt) = self.operations.get(id) else {
                continue;
            };
            let is_terminal = matches!(receipt.status.as_str(), "Succeeded" | "Failed");
            let is_protected = !is_terminal
                || receipt.manual_intervention
                || self.backup_recovery.contains_key(id)
                || self.security_key_rotation.values().any(|v| v == id);
            if !is_protected {
                terminal_ids.push(id.clone());
            }
        }
        if terminal_ids.len() > max_terminal {
            let excess = terminal_ids.len() - max_terminal;
            for remove_id in terminal_ids.into_iter().take(excess) {
                self.operations.remove(&remove_id);
            }
            self.operation_order
                .retain(|id| self.operations.contains_key(id));
        }
    }
}
#[derive(Clone)]
pub struct Store {
    _lock: Option<Arc<std::fs::File>>,
    pub journal: Arc<Mutex<Journal>>,
    pub path: Option<PathBuf>,
    pub token: Arc<String>,
    pub(crate) previous_token: Option<Arc<crate::auth::PreviousToken>>,
    pub identity: String,
}
impl Store {
    pub fn new(token: String, identity: String) -> Self {
        Self {
            journal: Arc::new(Mutex::new(Journal::default())),
            path: None,
            _lock: None,
            token: Arc::new(token),
            previous_token: None,
            identity,
        }
    }
    pub async fn open(token: String, identity: String, path: PathBuf) -> Result<Self, ApiError> {
        use std::os::unix::fs::PermissionsExt;
        let parent = path.parent().ok_or_else(|| {
            tracing::error!(path = %path.display(), "agent state path has no parent directory");
            ApiError::Internal
        })?;
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| {
                tracing::error!(path = %parent.display(), error = %error, "failed to create agent state directory");
                ApiError::Internal
            })?;
        tokio::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))
            .await
            .map_err(|error| {
                tracing::error!(path = %parent.display(), error = %error, "failed to set permissions on agent state directory");
                ApiError::Internal
            })?;
        use std::os::unix::fs::OpenOptionsExt;
        let lock_path = path.with_extension("lock");
        let lock = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .mode(0o600)
            .open(&lock_path)
            .map_err(|error| {
                tracing::error!(path = %lock_path.display(), error = %error, "failed to open agent state lock file");
                ApiError::Internal
            })?;
        lock.try_lock().map_err(|error| {
            tracing::error!(path = %lock_path.display(), error = %error, "failed to lock agent state file");
            ApiError::Conflict
        })?;
        let mut journal: Journal = match tokio::fs::read(&path).await {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| {
                tracing::error!(path = %path.display(), error = %error, "failed to parse agent operations journal");
                ApiError::Internal
            })?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Journal::default(),
            Err(error) => {
                tracing::error!(path = %path.display(), error = %error, "failed to read agent operations journal");
                return Err(ApiError::Internal);
            }
        };
        for receipt in journal.operations.values_mut() {
            if receipt.status == "Running" {
                receipt.status = "Interrupted".into();
                receipt.manual_intervention = true;
            }
        }
        let store = Self {
            journal: Arc::new(Mutex::new(journal)),
            path: Some(path),
            _lock: Some(Arc::new(lock)),
            token: Arc::new(token),
            previous_token: None,
            identity,
        };
        store.save(&*store.journal.lock().await).await?;
        Ok(store)
    }
    pub fn with_previous_token(mut self, previous: Option<crate::auth::PreviousToken>) -> Self {
        self.previous_token = previous.map(Arc::new);
        self
    }
    /// Share the locked journal handle while updating authentication credentials.
    pub fn with_credentials(
        &self,
        token: String,
        identity: String,
        previous: Option<crate::auth::PreviousToken>,
    ) -> Self {
        Self {
            _lock: self._lock.clone(),
            journal: self.journal.clone(),
            path: self.path.clone(),
            token: Arc::new(token),
            previous_token: previous.map(Arc::new),
            identity,
        }
    }
    pub async fn save(&self, journal: &Journal) -> Result<(), ApiError> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let path = self.path.clone().ok_or(ApiError::Forbidden)?;
        let path_display = path.display().to_string();
        let bytes = serde_json::to_vec(journal).map_err(|error| {
            tracing::error!(path = %path_display, error = %error, "failed to serialize agent operations journal");
            ApiError::Internal
        })?;
        tokio::task::spawn_blocking(move || {
            let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
            if std::fs::symlink_metadata(parent)?.file_type().is_symlink() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "refusing symlinked state directory",
                ));
            }
            let temp = path.with_extension("tmp");
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&temp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            std::fs::rename(temp, &path)?;
            std::fs::File::open(parent)?.sync_all()
        })
        .await
        .map_err(|error| {
            tracing::error!(path = %path_display, error = %error, "agent state save task failed");
            ApiError::Internal
        })?
        .map_err(|error| {
            tracing::error!(path = %path_display, error = %error, "failed to save agent operations journal");
            ApiError::Internal
        })
    }
    pub fn verify(&self, expires: &str, signature: &str, body: &[u8]) -> Result<(), ApiError> {
        let expires_at: u64 = expires.parse().map_err(|_| ApiError::Forbidden)?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| ApiError::Internal)?
            .as_secs();
        if expires_at < now || expires_at > now + 60 {
            return Err(ApiError::Forbidden);
        }
        let bytes = decode_hex(signature).ok_or(ApiError::Forbidden)?;
        let valid = |key: &str| -> Result<bool, ApiError> {
            let mut mac =
                Hmac::<Sha256>::new_from_slice(key.as_bytes()).map_err(|_| ApiError::Internal)?;
            mac.update(format!("{expires}\n{}\n", self.identity).as_bytes());
            mac.update(body);
            Ok(mac.verify_slice(&bytes).is_ok())
        };
        if valid(&self.token)? {
            return Ok(());
        }
        if let Some(previous) = self
            .previous_token
            .as_ref()
            .and_then(|previous| previous.key_at(now))
            && valid(previous)?
        {
            return Ok(());
        }
        Err(ApiError::Forbidden)
    }
}
fn decode_hex(value: &str) -> Option<Vec<u8>> {
    if value.len() != 64 {
        return None;
    }
    (0..value.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(value.get(i..i + 2)?, 16).ok())
        .collect()
}
pub fn fingerprint(body: &[u8]) -> String {
    format!("{:x}", Sha256::digest(body))
}
pub fn name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}
fn uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok()
}
pub fn image(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"./:@_-".contains(&b))
}
impl Limits {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !(10_000_000..=256_000_000_000).contains(&self.nano_cpus)
            || !(6 * 1024 * 1024..=1024_i64.pow(4)).contains(&self.memory_bytes)
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
}
impl ContainerConfig {
    pub fn validate(&self) -> Result<(), ApiError> {
        self.limits.validate()?;
        if !name(&self.name)
            || !image(&self.image)
            || self.command.len() > 64
            || self
                .command
                .iter()
                .any(|v| v.len() > 4096 || v.contains('\0'))
            || self.environment.len() > 100
            || self.environment.iter().any(|(k, v)| {
                k.is_empty()
                    || k.len() > 128
                    || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    || v.len() > 8192
                    || v.contains('\0')
            })
            || self.ports.len() > 32
            || self.ports.iter().any(|p| {
                p.host == 0 || p.container == 0 || !["tcp", "udp"].contains(&p.protocol.as_str())
            })
            || self.mounts.len() > 32
            || self.mounts.iter().any(|m| {
                !uuid(&m.resource_id)
                    || !m.destination.starts_with('/')
                    || m.destination.contains("..")
                    || m.destination.contains("docker.sock")
                    || m.destination.len() > 256
                    || m.destination == "/"
                    || m.destination.contains('\0')
            })
            || self.networks.len() > 8
            || self.networks.iter().any(|n| !uuid(n))
            || !["no", "always", "unless-stopped", "on-failure"]
                .contains(&self.restart_policy.as_str())
            || self.healthcheck.len() > 32
            || self
                .healthcheck
                .iter()
                .any(|v| v.len() > 1024 || v.contains('\0'))
            || self.labels.len() > 20
            || self
                .labels
                .iter()
                .any(|(k, v)| k.starts_with("io.syscraft.") || k.len() > 128 || v.len() > 256)
        {
            return Err(ApiError::Validation);
        }
        let mut ports = std::collections::HashSet::new();
        if self
            .ports
            .iter()
            .any(|p| !ports.insert((p.host, &p.protocol)))
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
}
impl Operation {
    pub fn validate(&self, identity: &str) -> Result<(), ApiError> {
        if !uuid(&self.id)
            || !uuid(&self.resource_id)
            || !uuid(&self.project_id)
            || self.server_identity != identity
        {
            return Err(ApiError::Forbidden);
        }
        match &self.request {
            Action::SecurityOperation { spec } => spec.validate(self),
            Action::BackupOperation { spec } => spec.validate(self),
            Action::DatabaseOperation { spec } => spec.validate(self),
            Action::WebsiteOperation { spec } => spec.validate(self),
            Action::GitDeployOperation { spec } => spec.validate(self),
            Action::ProxyOperation { spec } => spec.validate(self),
            Action::ContainerCreate { config } => config.validate(),
            Action::ContainerResources { limits } => limits.validate(),
            Action::VolumeCreate { name: n } | Action::NetworkCreate { name: n } if !name(n) => {
                Err(ApiError::Validation)
            }
            Action::ImagePull {
                reference,
                credential_ref,
            } if !image(reference) || credential_ref.as_ref().is_some_and(|v| !name(v)) => {
                Err(ApiError::Validation)
            }
            Action::NetworkConnect {
                container_resource_id,
            }
            | Action::NetworkDisconnect {
                container_resource_id,
            } if !uuid(container_resource_id) => Err(ApiError::Validation),
            _ => Ok(()),
        }
    }
}
pub fn labels_match(
    labels: &BTreeMap<String, String>,
    owned: &Owned,
    identity: &str,
    docker_id: &str,
) -> bool {
    owned.server_identity == identity
        && owned.docker_id == docker_id
        && labels
            .get("io.syscraft.managed")
            .is_some_and(|v| v == "true")
        && labels.get("io.syscraft.resource-id") == Some(&owned.resource_id)
        && labels.get("io.syscraft.project-id") == Some(&owned.project_id)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prevents_unknown_docker_options() {
        assert!(
            serde_json::from_value::<ContainerConfig>(serde_json::json!({"privileged":true}))
                .is_err()
        );
        assert!(!name("../../escape"));
        assert!(!image("nginx;shutdown"));
        assert!(
            Limits {
                nano_cpus: 1,
                memory_bytes: 0
            }
            .validate()
            .is_err()
        );
    }
    #[test]
    fn labels_alone_never_authorize() {
        let owned = Owned {
            resource_id: "r".into(),
            project_id: "p".into(),
            server_identity: "server".into(),
            kind: "container".into(),
            docker_id: "actual".into(),
            digest: None,
        };
        let labels = BTreeMap::from([
            ("io.syscraft.managed".into(), "true".into()),
            ("io.syscraft.resource-id".into(), "r".into()),
            ("io.syscraft.project-id".into(), "p".into()),
        ]);
        assert!(labels_match(&labels, &owned, "server", "actual"));
        assert!(!labels_match(&labels, &owned, "other", "actual"));
        assert!(!labels_match(&labels, &owned, "server", "spoofed"));
    }
    #[test]
    fn rejects_unsigned_capabilities() {
        let store = Store::new("a".repeat(64), "local".into());
        assert!(store.verify("0", &"0".repeat(64), b"{}").is_err());
    }
    #[test]
    fn capabilities_bind_the_exact_body_server_and_expiry() {
        let token = "a".repeat(64);
        let store = Store::new(token.clone(), "server".into());
        let expires = (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 45)
            .to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes()).unwrap();
        mac.update(format!("{expires}\nserver\n{{}}").as_bytes());
        let signature = mac
            .finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        assert!(store.verify(&expires, &signature, b"{}").is_ok());
        assert!(
            store
                .verify(&expires, &signature, b"{\"action\":\"delete\"}")
                .is_err()
        );
        assert!(
            Store::new(token, "other".into())
                .verify(&expires, &signature, b"{}")
                .is_err()
        );
    }
    #[tokio::test]
    async fn shared_store_credentials_keep_lock_and_journal_compaction_preserves_protected_entries()
    {
        let dir =
            std::env::temp_dir().join(format!("syscraft-store-test-{}", uuid::Uuid::new_v4()));
        let state = dir.join("operations.json");
        let base = Store::open("a".repeat(64), "id-1".into(), state.clone())
            .await
            .unwrap();
        let rotated = base.with_credentials("b".repeat(64), "id-2".into(), None);
        {
            let mut journal = rotated.journal.lock().await;
            for i in 0..10 {
                journal.record_operation(Receipt {
                    operation_kind: None,
                    id: format!("op-done-{i}"),
                    resource_id: "r".into(),
                    status: "Succeeded".into(),
                    progress: 100,
                    code: None,
                    docker_id: None,
                    digest: None,
                    manual_intervention: false,
                    fingerprint: "f".into(),
                    result: None,
                });
            }
            journal.record_operation(Receipt {
                operation_kind: None,
                id: "op-interrupted".into(),
                resource_id: "r".into(),
                status: "Interrupted".into(),
                progress: 10,
                code: None,
                docker_id: None,
                digest: None,
                manual_intervention: true,
                fingerprint: "f".into(),
                result: None,
            });
            journal.compact(3);
            assert!(journal.operations.contains_key("op-interrupted"));
            assert!(journal.operations.contains_key("op-done-9"));
            assert!(!journal.operations.contains_key("op-done-0"));
            rotated.save(&journal).await.unwrap();
        }
        assert!(state.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
