use super::{
    BackupError, Result,
    models::{Limits, Repository, Retention},
    repository::{Session, full_snapshot, identifier},
};
use crate::{
    error::ApiError,
    operations::{Operation, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "command", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Initialize,
    Backup {
        source: super::adapters::Source,
        policy_id: String,
        run_id: String,
        consistency: String,
    },
    Inspect,
    Check {
        full_data: bool,
    },
    Stats,
    VerifyFiles {
        snapshot_id: String,
        resource_id: String,
        policy_id: String,
        resource_type: String,
    },
    RestoreDatabase {
        snapshot_id: String,
        resource_id: String,
        policy_id: String,
        target: Box<super::adapters::DatabaseRestoreTarget>,
    },
    RetentionPreview {
        resource_id: String,
        policy_id: String,
        retention: Retention,
    },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    pub repository: Repository,
    pub limits: Limits,
    pub request: Request,
}
impl Spec {
    pub fn validate(&self, op: &Operation) -> std::result::Result<(), ApiError> {
        identifier(&self.repository.id)?;
        if self.repository.id != op.resource_id || op.project_id != op.resource_id {
            return Err(ApiError::Forbidden);
        }
        if let Request::VerifyFiles {
            snapshot_id,
            resource_id,
            policy_id,
            resource_type,
        } = &self.request
        {
            full_snapshot(snapshot_id)?;
            identifier(resource_id)?;
            identifier(policy_id)?;
            if !["website", "database", "volume", "configuration"].contains(&resource_type.as_str())
            {
                return Err(ApiError::Validation);
            }
        }
        if let Request::RestoreDatabase {
            snapshot_id,
            resource_id,
            policy_id,
            target,
        } = &self.request
        {
            full_snapshot(snapshot_id)?;
            identifier(resource_id)?;
            identifier(policy_id)?;
            target.validate(op, resource_id)?;
        }
        if let Request::RetentionPreview {
            resource_id,
            policy_id,
            retention,
        } = &self.request
        {
            identifier(resource_id)?;
            identifier(policy_id)?;
            if !retention.validate() {
                return Err(ApiError::Validation);
            }
        }
        if let Request::Backup {
            source,
            policy_id,
            run_id,
            consistency,
        } = &self.request
        {
            source.validate()?;
            identifier(policy_id)?;
            identifier(run_id)?;
            if !["offline", "best_effort"].contains(&consistency.as_str()) {
                return Err(ApiError::Validation);
            }
        }
        Ok(())
    }
}
pub fn root() -> PathBuf {
    std::env::var_os("SYSCRAFT_BACKUP_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/var/lib/syscraft/backups"))
}
pub async fn execute(
    store: &Store,
    operation: &Operation,
    spec: &Spec,
) -> std::result::Result<(), ApiError> {
    spec.validate(operation)?;
    let session = Session::open(
        &root(),
        &store.identity,
        spec.repository.clone(),
        spec.limits.clone(),
        matches!(spec.request, Request::Initialize),
    )?;
    let result = if let Request::Backup {
        source,
        policy_id,
        run_id,
        consistency,
    } = &spec.request
    {
        stage(store, operation, "capture_started", 15).await?;
        let (payload, manifest, bytes) =
            super::adapters::capture(store, operation, &session, source, consistency).await?;
        stage(store, operation, "source_captured", 60).await?;
        let snapshot = session
            .backup(&payload, source.resource_id(), policy_id, run_id)
            .await?;
        stage(store, operation, "snapshot_recorded", 95).await?;
        json!({"snapshot":snapshot,"bytes":bytes,"verification":"metadata_verified","manifest":{"format":manifest.format,"resource_type":manifest.resource_type,"resource_id":manifest.resource_id,"engine_version":manifest.engine_version,"engine":manifest.metadata.get("engine"),"consistency":manifest.consistency,"files":manifest.files,"agent_version":manifest.agent_version}})
    } else if let Request::VerifyFiles {
        snapshot_id,
        resource_id,
        policy_id,
        resource_type,
    } = &spec.request
    {
        stage(store, operation, "restoring_snapshot_files", 15).await?;
        super::restore::verify_files(
            &session,
            &store.identity,
            snapshot_id,
            resource_id,
            policy_id,
            resource_type,
        )
        .await?
    } else if let Request::RestoreDatabase {
        snapshot_id,
        resource_id,
        policy_id,
        target,
    } = &spec.request
    {
        stage(store, operation, "restoring_snapshot_files", 15).await?;
        let (directory, manifest, _) = super::restore::read_snapshot(
            &session,
            &store.identity,
            snapshot_id,
            resource_id,
            policy_id,
            "database",
        )
        .await?;
        super::adapters::restore_database(store, operation, &session, target, &directory, &manifest)
            .await?
    } else {
        repository_command(&session, &spec.request).await?
    };
    let mut journal = store.journal.lock().await;
    let receipt = journal
        .operations
        .get_mut(&operation.id)
        .ok_or(ApiError::Internal)?;
    receipt.result = Some(result);
    store.save(&journal).await
}
async fn repository_command(session: &Session, request: &Request) -> Result<Value> {
    match request {
        Request::Backup { .. } | Request::VerifyFiles { .. } | Request::RestoreDatabase { .. } => {
            Err(BackupError::Validation)
        }
        Request::Initialize => session.initialize().await,
        Request::Inspect => session.inspect().await,
        Request::Check { full_data } => session.check(*full_data).await,
        Request::Stats => {
            session.inspect().await?;
            let value: Value = serde_json::from_slice(
                &session
                    .command(&["stats".into(), "--mode=raw-data".into()])
                    .await?,
            )
            .map_err(|_| BackupError::Integrity)?;
            let bytes = value["total_size"].as_u64().ok_or(BackupError::Integrity)?;
            Ok(json!({"stats":{"total_size":bytes}}))
        }
        Request::RetentionPreview {
            resource_id,
            policy_id,
            retention,
        } => {
            let value = session
                .retention_preview(resource_id, policy_id, retention)
                .await?;
            let mut remove = Vec::new();
            for group in value.as_array().ok_or(BackupError::Integrity)? {
                if let Some(snapshots) = group["remove"].as_array() {
                    for snapshot in snapshots {
                        let id = snapshot["id"].as_str().ok_or(BackupError::Integrity)?;
                        full_snapshot(id)?;
                        remove.push(id.to_owned());
                    }
                }
            }
            remove.sort();
            remove.dedup();
            Ok(json!({"preview":remove}))
        }
    }
}

pub async fn stage(
    store: &Store,
    operation: &Operation,
    name: &str,
    progress: u8,
) -> std::result::Result<(), ApiError> {
    let mut journal = store.journal.lock().await;
    let receipt = journal
        .operations
        .get_mut(&operation.id)
        .ok_or(ApiError::Internal)?;
    let result = receipt.result.get_or_insert_with(|| json!({"steps":[]}));
    if let Some(steps) = result.get_mut("steps").and_then(Value::as_array_mut) {
        steps.push(json!(name));
    }
    receipt.progress = progress;
    store.save(&journal).await
}
