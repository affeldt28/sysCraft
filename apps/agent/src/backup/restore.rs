use super::{BackupError, Result, models::Manifest, repository::Session};
use crate::{
    error::ApiError,
    hosting::WebsiteSpec,
    operations::{Operation, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WebsiteRestoreSource {
    repository: super::models::Repository,
    limits: super::models::Limits,
    snapshot_id: String,
    resource_id: String,
    policy_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) overwrite_site_id: Option<String>,
}

impl WebsiteRestoreSource {
    pub(crate) fn validate(
        &self,
        op: &Operation,
        spec: &WebsiteSpec,
    ) -> std::result::Result<(), ApiError> {
        super::repository::full_snapshot(&self.snapshot_id)?;
        for id in [&self.repository.id, &self.resource_id, &self.policy_id] {
            super::repository::identifier(id)?;
        }
        if let Some(target) = &self.overwrite_site_id {
            super::repository::identifier(target)?;
            if target == &op.resource_id {
                return Err(ApiError::Validation);
            }
        }
        if self.resource_id == op.resource_id
            || spec.command != "deploy"
            || spec.runtime.r#type != "wordpress"
            || spec.managed_database.is_none()
            || spec.hostnames.len() != 1
            || spec.hostnames[0] != format!("restore-{}.localhost", op.resource_id)
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }

    pub(crate) async fn prepare(
        &self,
        store: &Store,
        op: &Operation,
        spec: &WebsiteSpec,
    ) -> std::result::Result<(Session, PathBuf), ApiError> {
        let session = Session::open(
            &super::coordinator::root(),
            &store.identity,
            self.repository.clone(),
            self.limits.clone(),
            false,
        )?;
        super::coordinator::record_workspace(store, op, &session).await?;
        let (directory, manifest, bytes) = read_snapshot(
            &session,
            &store.identity,
            &self.snapshot_id,
            &self.resource_id,
            &self.policy_id,
            "website",
        )
        .await?;
        if bytes > session.limits.temporary_bytes / 3 {
            return Err(BackupError::Limit.into());
        }
        let binding = spec.managed_database.as_ref().ok_or(ApiError::Validation)?;
        let version = &binding.instance.configuration.version;
        if manifest.metadata["website"]["runtime"]
            != serde_json::to_value(&spec.runtime).map_err(|_| ApiError::Internal)?
            || !manifest.engine_version.as_deref().is_some_and(|source| {
                source == version || source.starts_with(&format!("{version}."))
            })
            || manifest.metadata["events"].as_bool().is_none()
        {
            return Err(BackupError::Integrity.into());
        }
        let archive = directory.join("files.tar");
        tokio::task::spawn_blocking(move || super::adapters::verify_file_archive(&archive, true))
            .await
            .map_err(|_| BackupError::Storage)??;
        Ok((session, directory))
    }
}

pub async fn verify_files(
    session: &Session,
    identity: &str,
    snapshot: &str,
    resource: &str,
    policy: &str,
    resource_type: &str,
) -> Result<Value> {
    let (directory, _, bytes) =
        read_snapshot(session, identity, snapshot, resource, policy, resource_type).await?;
    if matches!(resource_type, "website" | "volume") {
        let archive = directory.join("files.tar");
        let wordpress = resource_type == "website";
        tokio::task::spawn_blocking(move || {
            super::adapters::verify_file_archive(&archive, wordpress)
        })
        .await
        .map_err(|_| BackupError::Storage)??;
    }
    Ok(json!({"verification":"files_verified","bytes":bytes}))
}

pub(super) async fn read_snapshot(
    session: &Session,
    identity: &str,
    snapshot: &str,
    resource: &str,
    policy: &str,
    resource_type: &str,
) -> Result<(PathBuf, Manifest, u64)> {
    let directory = session.restore(snapshot, resource, policy).await?;
    let manifest_path = directory.join("manifest.json");
    if file_size(&manifest_path)? > 1024 * 1024 {
        return Err(BackupError::Limit);
    }
    let manifest: Manifest = serde_json::from_slice(
        &tokio::fs::read(manifest_path)
            .await
            .map_err(|_| BackupError::Storage)?,
    )
    .map_err(|_| BackupError::Integrity)?;
    let expected: &[&str] = match (resource_type, manifest.metadata["engine"].as_str()) {
        ("website", Some("mariadb")) => &["files.tar", "database.sql"],
        ("database", Some("mariadb")) => &["database.sql"],
        ("database", Some("postgres")) => &["database.dump"],
        ("volume", _) => &["files.tar"],
        ("configuration", _) => &["configuration.json"],
        _ => return Err(BackupError::Integrity),
    };
    if manifest.format != 1
        || manifest.server_identity != identity
        || manifest.resource_id != resource
        || manifest.resource_type != resource_type
        || manifest.files != expected
        || std::fs::read_dir(&directory)
            .map_err(|_| BackupError::Storage)?
            .count()
            != expected.len() + 1
    {
        return Err(BackupError::Integrity);
    }
    let mut bytes = 0_u64;
    for name in expected {
        bytes = bytes
            .checked_add(file_size(&directory.join(name))?)
            .ok_or(BackupError::Limit)?;
    }
    Ok((directory, manifest, bytes))
}

fn file_size(path: &Path) -> Result<u64> {
    let metadata = std::fs::symlink_metadata(path).map_err(|_| BackupError::Integrity)?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(BackupError::Integrity);
    }
    Ok(metadata.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::{
        models::{Destination, Limits, Repository, Secret},
        repository::{private_directory, private_file},
    };

    #[tokio::test]
    #[ignore = "requires the pinned Restic test executable"]
    async fn encrypted_repository_verifies_owned_manifest_and_files() {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "syscraft-file-verification-{}",
            uuid::Uuid::new_v4()
        ));
        let identity = "isolated-test";
        let repository = Repository {
            id: uuid::Uuid::new_v4().to_string(),
            destination: Destination::Local,
            password: Secret("b".repeat(64)),
            access_key: None,
            secret_key: None,
        };
        let resource = uuid::Uuid::new_v4().to_string();
        let policy = uuid::Uuid::new_v4().to_string();
        let session = Session::open(&root, identity, repository, Limits::default(), true).unwrap();
        session.initialize().await.unwrap();
        let payload = session.workspace.join("payload");
        private_directory(&payload).unwrap();
        private_file(&payload.join("configuration.json"), b"{}").unwrap();
        let manifest = Manifest {
            format: 1,
            resource_type: "configuration".into(),
            resource_id: resource.clone(),
            server_identity: identity.into(),
            engine_version: None,
            consistency: "offline".into(),
            agent_version: env!("CARGO_PKG_VERSION").into(),
            created_at: 0,
            files: vec!["configuration.json".into()],
            metadata: json!({}),
        };
        private_file(
            &payload.join("manifest.json"),
            &serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        let snapshot = session
            .backup(
                &payload,
                &resource,
                &policy,
                &uuid::Uuid::new_v4().to_string(),
            )
            .await
            .unwrap();
        assert!(matches!(
            verify_files(
                &session,
                identity,
                &snapshot.id,
                &resource,
                &uuid::Uuid::new_v4().to_string(),
                "configuration"
            )
            .await,
            Err(BackupError::Ownership)
        ));
        assert_eq!(
            verify_files(
                &session,
                identity,
                &snapshot.id,
                &resource,
                &policy,
                "configuration"
            )
            .await
            .unwrap(),
            json!({"verification":"files_verified","bytes":2})
        );
        drop(session);
        assert_eq!(
            std::fs::read_dir(root.join("workspaces")).unwrap().count(),
            0
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
