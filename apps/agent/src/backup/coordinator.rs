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
    RestoreVolume {
        snapshot_id: String,
        resource_id: String,
        policy_id: String,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        overwrite_resource_id: Option<String>,
    },
    TestVolume {
        snapshot_id: String,
        resource_id: String,
        policy_id: String,
    },
    RetentionPreview {
        resource_id: String,
        policy_id: String,
        retention: Retention,
    },
    RetentionApply {
        resource_id: String,
        policy_id: String,
        retention: Retention,
        approved: Vec<String>,
    },
    Prune,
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
        if let Request::TestVolume {
            snapshot_id,
            resource_id,
            policy_id,
        } = &self.request
        {
            full_snapshot(snapshot_id)?;
            identifier(resource_id)?;
            identifier(policy_id)?;
        }
        if let Request::RestoreVolume {
            snapshot_id,
            resource_id,
            policy_id,
            name,
            overwrite_resource_id,
        } = &self.request
        {
            full_snapshot(snapshot_id)?;
            identifier(resource_id)?;
            identifier(policy_id)?;
            if let Some(target) = overwrite_resource_id {
                identifier(target)?;
                if crate::hosting::component(&op.id, "restore-volume") == *target {
                    return Err(ApiError::Validation);
                }
            }
            if !crate::operations::name(name)
                || crate::hosting::component(&op.id, "restore-volume") == *resource_id
            {
                return Err(ApiError::Validation);
            }
        }
        if let Request::RetentionPreview {
            resource_id,
            policy_id,
            retention,
        }
        | Request::RetentionApply {
            resource_id,
            policy_id,
            retention,
            ..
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
pub(crate) async fn record_workspace(
    store: &Store,
    operation: &Operation,
    session: &Session,
) -> std::result::Result<String, ApiError> {
    let workspace_name = session
        .workspace
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(ApiError::Internal)?
        .to_owned();
    identifier(&workspace_name)?;
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(operation.id.clone())
            .or_default()
            .workspace = Some(workspace_name.clone());
        store.save(&journal).await?;
    }
    Ok(workspace_name)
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
    let workspace_name = record_workspace(store, operation, &session).await?;
    let result = if let Request::Backup {
        source,
        policy_id,
        run_id,
        consistency,
    } = &spec.request
    {
        stage(store, operation, "capture_started", 15).await?;
        let (payload, manifest, bytes) = Box::pin(super::adapters::capture(
            store,
            operation,
            &session,
            source,
            consistency,
        ))
        .await?;
        stage(store, operation, "source_captured", 60).await?;
        let snapshot = session
            .backup(&payload, source.resource_id(), policy_id, run_id)
            .await?;
        stage(store, operation, "snapshot_recorded", 95).await?;
        let mut summary = json!({"format":manifest.format,"resource_type":manifest.resource_type,"resource_id":manifest.resource_id,"engine_version":manifest.engine_version,"engine":manifest.metadata.get("engine"),"consistency":manifest.consistency,"files":manifest.files,"agent_version":manifest.agent_version});
        if manifest.resource_type == "database" && manifest.metadata["engine"] == "mariadb" {
            summary["routines"] = manifest.metadata["routines"].clone();
            summary["events"] = manifest.metadata["events"].clone();
            if let Some(objects) = manifest.metadata.get("maria_objects") {
                summary["views"] = json!(objects["views"].as_i64().is_some_and(|count| count > 0));
                summary["triggers"] =
                    json!(objects["triggers"].as_i64().is_some_and(|count| count > 0));
            }
        }
        if manifest.resource_type == "website" {
            summary["wordpress_runtime"] = manifest.metadata["website"]["runtime"].clone();
        }
        json!({"snapshot":snapshot,"bytes":bytes,"verification":"metadata_verified","manifest":summary})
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
        Box::pin(super::adapters::restore_database(
            store, operation, &session, target, &directory, &manifest,
        ))
        .await?
    } else if let Request::TestVolume {
        snapshot_id,
        resource_id,
        policy_id,
    } = &spec.request
    {
        stage(store, operation, "restoring_snapshot_files", 15).await?;
        let (directory, _, _) = super::restore::read_snapshot(
            &session,
            &store.identity,
            snapshot_id,
            resource_id,
            policy_id,
            "volume",
        )
        .await?;
        super::adapters::test_volume(store, operation, &session, &directory.join("files.tar"))
            .await?
    } else if let Request::RestoreVolume {
        snapshot_id,
        resource_id,
        policy_id,
        name,
        overwrite_resource_id,
    } = &spec.request
    {
        stage(store, operation, "restoring_snapshot_files", 15).await?;
        let (directory, _, _) = super::restore::read_snapshot(
            &session,
            &store.identity,
            snapshot_id,
            resource_id,
            policy_id,
            "volume",
        )
        .await?;
        Box::pin(super::adapters::restore_volume(
            store,
            operation,
            &session,
            &directory.join("files.tar"),
            name,
            overwrite_resource_id.as_deref(),
        ))
        .await?
    } else if let Request::RetentionApply {
        resource_id,
        policy_id,
        retention,
        approved,
    } = &spec.request
    {
        let survivors = session
            .retention_survivors(resource_id, policy_id, retention, approved)
            .await?;
        {
            let mut journal = store.journal.lock().await;
            journal
                .backup_recovery
                .entry(operation.id.clone())
                .or_default()
                .retention_survivors = Some(survivors.clone());
            store.save(&journal).await?;
        }
        let removed = session.forget_reviewed(approved, &survivors).await?;
        json!({"removed":removed,"verification":"repository_checked","full_data":false})
    } else {
        repository_command(&session, &spec.request).await?
    };
    super::repository::remove_recorded_workspace(&root(), &workspace_name)?;
    drop(session);
    let mut journal = store.journal.lock().await;
    let receipt = journal
        .operations
        .get_mut(&operation.id)
        .ok_or(ApiError::Internal)?;
    let running = receipt.clone();
    receipt.result = Some(result);
    receipt.status = "Succeeded".into();
    receipt.progress = 100;
    let recovery = journal.backup_recovery.remove(&operation.id);
    // Persist verification and terminal status together so a restart can return
    // the completed receipt without re-running infrastructure mutations.
    if let Err(error) = store.save(&journal).await {
        journal.operations.insert(operation.id.clone(), running);
        if let Some(recovery) = recovery {
            journal
                .backup_recovery
                .insert(operation.id.clone(), recovery);
        }
        return Err(error);
    }
    Ok(())
}
pub(crate) async fn recover_retention(
    store: &Store,
    operation: &Operation,
    spec: &Spec,
) -> std::result::Result<Option<Value>, ApiError> {
    let Request::RetentionApply { approved, .. } = &spec.request else {
        return Ok(None);
    };
    let recovery = store
        .journal
        .lock()
        .await
        .backup_recovery
        .get(&operation.id)
        .cloned();
    let Some(recovery) = recovery else {
        return Ok(None);
    };
    let Some(survivors) = recovery.retention_survivors else {
        return Ok(None);
    };
    spec.validate(operation)?;
    let session = Session::open(
        &root(),
        &store.identity,
        spec.repository.clone(),
        spec.limits.clone(),
        false,
    )?;
    session
        .verify_retention_removal(approved, &survivors)
        .await?;
    if let Some(workspace) = recovery.workspace {
        super::repository::remove_recorded_workspace(&root(), &workspace)?;
    }
    Ok(Some(
        json!({"removed":approved,"verification":"repository_checked","full_data":false}),
    ))
}

async fn repository_command(session: &Session, request: &Request) -> Result<Value> {
    match request {
        Request::Backup { .. }
        | Request::VerifyFiles { .. }
        | Request::RestoreDatabase { .. }
        | Request::TestVolume { .. }
        | Request::RestoreVolume { .. }
        | Request::RetentionApply { .. } => Err(BackupError::Validation),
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
        } => Ok(
            json!({"preview":session.retention_candidates(resource_id, policy_id, retention).await?}),
        ),
        Request::Prune => {
            session.prune().await?;
            Ok(json!({"pruned":true,"verification":"repository_checked","full_data":false}))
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
