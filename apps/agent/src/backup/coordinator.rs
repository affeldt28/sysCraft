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
    Inspect,
    Check {
        full_data: bool,
    },
    Stats,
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
        Ok(())
    }
}
pub fn root() -> PathBuf {
    std::env::var_os("FERRIX_BACKUP_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/var/lib/ferrix/backups"))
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
    let result = repository_command(&session, &spec.request).await?;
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
