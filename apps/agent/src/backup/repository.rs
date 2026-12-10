use super::{
    BackupError, Result,
    models::{Destination, Limits, Repository, Retention, Snapshot},
    process,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::os::{
    fd::AsRawFd,
    unix::fs::{OpenOptionsExt, PermissionsExt},
};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    path::{Component, Path, PathBuf},
};
use subtle::ConstantTimeEq;

pub fn identifier(value: &str) -> Result<()> {
    uuid::Uuid::parse_str(value).map_err(|_| BackupError::Validation)?;
    if value.len() != 36 || value != value.to_ascii_lowercase() {
        return Err(BackupError::Validation);
    }
    Ok(())
}
pub fn full_snapshot(value: &str) -> Result<()> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(BackupError::Validation);
    }
    Ok(())
}
pub fn private_directory(path: &Path) -> Result<()> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(BackupError::Validation);
    }
    // Reject symlinks in every existing ancestor, including the root itself.
    let mut cursor = PathBuf::new();
    for component in path.components() {
        cursor.push(component);
        match std::fs::symlink_metadata(&cursor) {
            Ok(m) if m.file_type().is_symlink() || !m.is_dir() => {
                return Err(BackupError::Ownership);
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(BackupError::Storage),
        }
    }
    let mut builder = std::fs::DirBuilder::new();
    use std::os::unix::fs::DirBuilderExt;
    builder
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|_| BackupError::Storage)?;
    let m = std::fs::metadata(path).map_err(|_| BackupError::Storage)?;
    if m.permissions().mode() & 0o077 != 0 {
        return Err(BackupError::Ownership);
    }
    Ok(())
}
pub fn private_file(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(|_| BackupError::Storage)?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| BackupError::Storage)
}
#[derive(Deserialize, Serialize)]
struct Registration {
    server: String,
    destination: Destination,
    password_digest: String,
    repository_id: Option<String>,
}
pub struct Session {
    pub workspace: PathBuf,
    pub root: PathBuf,
    pub repository: Repository,
    pub identity: String,
    pub portable: bool,
    pub limits: Limits,
    environment: BTreeMap<String, String>,
    executable: PathBuf,
    _lock: File,
}
impl Drop for Session {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        for value in self.environment.values_mut() {
            value.zeroize();
        }
        let _ = std::fs::remove_dir_all(&self.workspace);
    }
}
impl Session {
    pub fn open(
        root: &Path,
        identity: &str,
        repository: Repository,
        limits: Limits,
        initialize: bool,
    ) -> Result<Self> {
        Self::open_with_mode(root, identity, repository, limits, initialize, false)
    }

    pub fn open_portable(
        root: &Path,
        source_identity: &str,
        repository: Repository,
        limits: Limits,
    ) -> Result<Self> {
        identifier(source_identity)?;
        if !matches!(repository.destination, Destination::S3 { .. }) {
            return Err(BackupError::Ownership);
        }
        Self::open_with_mode(root, source_identity, repository, limits, false, true)
    }

    fn open_with_mode(
        root: &Path,
        identity: &str,
        repository: Repository,
        limits: Limits,
        initialize: bool,
        portable: bool,
    ) -> Result<Self> {
        identifier(&repository.id)?;
        if !(60..=480).contains(&limits.timeout_seconds)
            || !(1024 * 1024..=1024_u64.pow(4)).contains(&limits.temporary_bytes)
            || repository.password.0.len() < 32
            || repository.password.0.len() > 128
            || repository.password.0.contains(['\n', '\r', '\0'])
        {
            return Err(BackupError::Validation);
        }
        private_directory(root)?;
        for directory in ["repositories", "registrations", "workspaces", "locks"] {
            private_directory(&root.join(directory))?;
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(root.join("locks").join(&repository.id))
            .map_err(|_| BackupError::Storage)?;
        lock.try_lock().map_err(|_| BackupError::Busy)?;
        if !portable {
            let registration = root
                .join("registrations")
                .join(format!("{}.json", repository.id));
            let digest = format!("{:x}", Sha256::digest(repository.password.0.as_bytes()));
            if registration.exists() {
                if std::fs::symlink_metadata(&registration)
                    .map_err(|_| BackupError::Storage)?
                    .file_type()
                    .is_symlink()
                {
                    return Err(BackupError::Ownership);
                }
                let saved: Registration = serde_json::from_slice(
                    &std::fs::read(&registration).map_err(|_| BackupError::Storage)?,
                )
                .map_err(|_| BackupError::Integrity)?;
                if saved.server != identity
                    || saved.destination != repository.destination
                    || !bool::from(saved.password_digest.as_bytes().ct_eq(digest.as_bytes()))
                {
                    return Err(BackupError::Ownership);
                }
            } else if initialize {
                private_file(
                    &registration,
                    &serde_json::to_vec(&Registration {
                        server: identity.into(),
                        destination: repository.destination.clone(),
                        password_digest: digest,
                        repository_id: None,
                    })
                    .map_err(|_| BackupError::Integrity)?,
                )?;
            } else {
                return Err(BackupError::Ownership);
            }
        }
        let location = match &repository.destination {
            Destination::Local => {
                if repository.access_key.is_some() || repository.secret_key.is_some() {
                    return Err(BackupError::Validation);
                }
                let path = root.join("repositories").join(&repository.id);
                private_directory(&path)?;
                path.to_str().ok_or(BackupError::Validation)?.to_owned()
            }
            Destination::S3 {
                endpoint,
                bucket,
                region,
            } => {
                let url = url::Url::parse(endpoint).map_err(|_| BackupError::Validation)?;
                if url.scheme() != "https"
                    || url.host_str().is_none()
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.query().is_some()
                    || url.fragment().is_some()
                    || url.path() != "/"
                    || !(3..=63).contains(&bucket.len())
                    || !bucket
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    || region.is_empty()
                    || region.len() > 64
                    || !region
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                {
                    return Err(BackupError::Validation);
                }
                for secret in [&repository.access_key, &repository.secret_key] {
                    if !secret.as_ref().is_some_and(|s| {
                        !s.0.is_empty() && s.0.len() <= 512 && !s.0.contains(['\n', '\r', '\0'])
                    }) {
                        return Err(BackupError::Validation);
                    }
                }
                format!(
                    "s3:{}/{}/syscraft/{:x}/{}",
                    endpoint.trim_end_matches('/'),
                    bucket,
                    Sha256::digest(identity.as_bytes()),
                    repository.id
                )
            }
        };
        let executable = process::executable("SYSCRAFT_RESTIC_BIN", "/usr/bin/restic")?;
        let workspace = root
            .join("workspaces")
            .join(uuid::Uuid::new_v4().to_string());
        private_directory(&workspace)?;
        // From this point Session::drop removes credentials on every return and cancellation.
        let mut session = Self {
            workspace,
            root: root.into(),
            repository,
            identity: identity.into(),
            portable,
            limits,
            environment: BTreeMap::new(),
            executable,
            _lock: lock,
        };
        let password = session.workspace.join("repository-password");
        private_file(&password, session.repository.password.0.as_bytes())?;
        session
            .environment
            .insert("RESTIC_REPOSITORY".into(), location);
        session.environment.insert(
            "RESTIC_PASSWORD_FILE".into(),
            password.to_string_lossy().into_owned(),
        );
        session.environment.insert(
            "RESTIC_CACHE_DIR".into(),
            session
                .workspace
                .join("cache")
                .to_string_lossy()
                .into_owned(),
        );
        session
            .environment
            .insert("RESTIC_READ_CONCURRENCY".into(), "2".into());
        session.environment.insert("GOMAXPROCS".into(), "2".into());
        if let Some(ca) = std::env::var_os("SYSCRAFT_BACKUP_CACERT") {
            let ca = std::fs::canonicalize(ca).map_err(|_| BackupError::Validation)?;
            session
                .environment
                .insert("RESTIC_CACERT".into(), ca.to_string_lossy().into_owned());
        }
        if let Destination::S3 { region, .. } = &session.repository.destination {
            session
                .environment
                .insert("AWS_DEFAULT_REGION".into(), region.clone());
            session.environment.insert(
                "AWS_ACCESS_KEY_ID".into(),
                session
                    .repository
                    .access_key
                    .as_ref()
                    .ok_or(BackupError::Validation)?
                    .0
                    .clone(),
            );
            session.environment.insert(
                "AWS_SECRET_ACCESS_KEY".into(),
                session
                    .repository
                    .secret_key
                    .as_ref()
                    .ok_or(BackupError::Validation)?
                    .0
                    .clone(),
            );
            // Never discover ambient credentials from an administrator's home or instance role.
            session
                .environment
                .insert("AWS_EC2_METADATA_DISABLED".into(), "true".into());
        }
        Ok(session)
    }
    pub async fn command(&self, args: &[String]) -> Result<Vec<u8>> {
        let mut arguments = vec![
            "--json".into(),
            "--retry-lock=0s".into(),
            format!("--limit-upload={}", self.limits.upload_kib),
            format!("--limit-download={}", self.limits.download_kib),
        ];
        arguments.extend_from_slice(args);
        let work = process::run(
            &self.executable,
            &arguments,
            &self.environment,
            &self.workspace,
            self.limits.timeout_seconds,
        );
        let quota = async {
            loop {
                if workspace_bytes(&self.workspace)? > self.limits.temporary_bytes {
                    return Err(BackupError::Limit);
                }
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
        };
        tokio::select! { result=work=>result, result=quota=>result }
    }
    pub async fn initialize(&self) -> Result<Value> {
        self.command(&["init".into(), "--repository-version=2".into()])
            .await?;
        self.inspect().await
    }
    pub async fn inspect(&self) -> Result<Value> {
        let config: Value =
            serde_json::from_slice(&self.command(&["cat".into(), "config".into()]).await?)
                .map_err(|_| BackupError::Integrity)?;
        let id = config["id"].as_str().ok_or(BackupError::Integrity)?;
        full_snapshot(id)?;
        if config["version"] != 2 {
            return Err(BackupError::Integrity);
        }
        if self.portable {
            return Ok(serde_json::json!({
                "repository_id": id,
                "format": 2,
                "remote": matches!(self.repository.destination, Destination::S3 { .. })
            }));
        }
        let path = self
            .root
            .join("registrations")
            .join(format!("{}.json", self.repository.id));
        let mut registration: Registration =
            serde_json::from_slice(&std::fs::read(&path).map_err(|_| BackupError::Storage)?)
                .map_err(|_| BackupError::Integrity)?;
        if registration
            .repository_id
            .as_ref()
            .is_some_and(|value| value != id)
        {
            return Err(BackupError::Ownership);
        }
        if registration.repository_id.is_none() {
            registration.repository_id = Some(id.into());
            let temporary = self.workspace.join("registration.json");
            private_file(
                &temporary,
                &serde_json::to_vec(&registration).map_err(|_| BackupError::Integrity)?,
            )?;
            std::fs::rename(temporary, path).map_err(|_| BackupError::Storage)?;
        }
        Ok(
            serde_json::json!({"repository_id":id,"format":2,"remote":matches!(self.repository.destination,Destination::S3{..})}),
        )
    }
    pub fn tags(&self, resource: &str, policy: &str) -> Result<Vec<String>> {
        identifier(resource)?;
        identifier(policy)?;
        Ok(vec![
            format!("syscraft-repository:{}", self.repository.id),
            format!("syscraft-resource:{resource}"),
            format!("syscraft-policy:{policy}"),
        ])
    }
    pub async fn snapshots(&self) -> Result<Vec<Snapshot>> {
        self.inspect().await?;
        let list: Vec<Snapshot> =
            serde_json::from_slice(&self.command(&["snapshots".into()]).await?)
                .map_err(|_| BackupError::Integrity)?;
        if list.len() > 10000 {
            return Err(BackupError::Limit);
        }
        for snapshot in &list {
            full_snapshot(&snapshot.id)?;
        }
        Ok(list)
    }
    pub async fn check(&self, full: bool) -> Result<Value> {
        self.inspect().await?;
        let mut args = vec!["check".into()];
        if full {
            args.push("--read-data".into());
        }
        self.command(&args).await?;
        Ok(serde_json::json!({"verification":"repository_checked","full_data":full}))
    }
    pub async fn backup(
        &self,
        source: &Path,
        resource: &str,
        policy: &str,
        run: &str,
    ) -> Result<Snapshot> {
        identifier(run)?;
        self.inspect().await?;
        if !source.starts_with(&self.workspace)
            || source == self.workspace
            || std::fs::symlink_metadata(source)
                .map_err(|_| BackupError::Storage)?
                .file_type()
                .is_symlink()
        {
            return Err(BackupError::Ownership);
        }
        let mut args = vec![
            "backup".into(),
            "--host".into(),
            format!("syscraft:{}", self.identity),
        ];
        let tags = self.tags(resource, policy)?;
        for tag in &tags {
            args.extend(["--tag".into(), tag.clone()]);
        }
        args.extend([
            "--tag".into(),
            format!("syscraft-run:{run}"),
            "--".into(),
            source.to_string_lossy().into_owned(),
        ]);
        self.command(&args).await?;
        // An exit code alone is insufficient: identify exactly one matching committed snapshot.
        let mut snapshots = self.snapshots().await?.into_iter().filter(|s| {
            tags.iter().all(|tag| s.tags.contains(tag))
                && s.tags.contains(&format!("syscraft-run:{run}"))
        });
        let snapshot = snapshots.next().ok_or(BackupError::Integrity)?;
        if snapshots.next().is_some() {
            return Err(BackupError::Integrity);
        }
        Ok(snapshot)
    }
    pub async fn restore(&self, snapshot: &str, resource: &str, policy: &str) -> Result<PathBuf> {
        full_snapshot(snapshot)?;
        let tags = self.tags(resource, policy)?;
        let owned = self
            .snapshots()
            .await?
            .into_iter()
            .find(|s| s.id == snapshot && tags.iter().all(|tag| s.tags.contains(tag)))
            .ok_or(BackupError::Ownership)?;
        // Restore only snapshots produced by the bounded SysCraft workspace adapter.
        let valid_payload_path = if self.portable {
            owned.paths.len() == 1
                && !owned.paths[0].contains("..")
                && owned.paths[0].contains("/workspaces/")
                && owned.paths[0].ends_with("/payload")
        } else {
            owned.paths.len() == 1
                && owned.paths[0].starts_with(&format!("{}/workspaces/", self.root.display()))
                && owned.paths[0].ends_with("/payload")
        };
        if !valid_payload_path {
            return Err(BackupError::Integrity);
        }
        let estimate: Value = serde_json::from_slice(
            &self
                .command(&[
                    "stats".into(),
                    "--mode=restore-size".into(),
                    snapshot.into(),
                ])
                .await?,
        )
        .map_err(|_| BackupError::Integrity)?;
        let bytes = estimate["total_size"]
            .as_u64()
            .ok_or(BackupError::Integrity)?;
        let quota = self
            .limits
            .temporary_bytes
            .saturating_sub(workspace_bytes(&self.workspace)?);
        if bytes > quota || u128::from(bytes) > available_bytes(&self.workspace)? {
            return Err(BackupError::Limit);
        }
        let target = self.workspace.join("restored");
        private_directory(&target)?;
        self.command(&[
            "restore".into(),
            format!("{snapshot}:{}", owned.paths[0]),
            "--target".into(),
            target.to_string_lossy().into_owned(),
            "--verify".into(),
        ])
        .await?;
        if workspace_bytes(&self.workspace)? > self.limits.temporary_bytes {
            return Err(BackupError::Limit);
        }
        Ok(target)
    }
    pub async fn retention_preview(
        &self,
        resource: &str,
        policy: &str,
        retention: &Retention,
    ) -> Result<Value> {
        if !retention.validate() {
            return Err(BackupError::Validation);
        }
        self.inspect().await?;
        let mut args = vec!["forget".into(), "--dry-run".into(), "--group-by=".into()];
        // A comma-separated tag selector is an AND expression. Never execute a broad repository policy.
        args.extend(["--tag".into(), self.tags(resource, policy)?.join(",")]);
        for (name, n) in [
            ("last", retention.last),
            ("hourly", retention.hourly),
            ("daily", retention.daily),
            ("weekly", retention.weekly),
            ("monthly", retention.monthly),
            ("yearly", retention.yearly),
        ] {
            if n > 0 {
                args.push(format!("--keep-{name}={n}"));
            }
        }
        serde_json::from_slice(&self.command(&args).await?).map_err(|_| BackupError::Integrity)
    }

    pub async fn retention_candidates(
        &self,
        resource: &str,
        policy: &str,
        retention: &Retention,
    ) -> Result<Vec<String>> {
        let preview = self.retention_preview(resource, policy, retention).await?;
        if preview.is_null() {
            return Ok(vec![]);
        }
        let mut ids = std::collections::BTreeSet::new();
        for group in preview.as_array().ok_or(BackupError::Integrity)? {
            if let Some(snapshots) = group["remove"].as_array() {
                for snapshot in snapshots {
                    let id = snapshot["id"].as_str().ok_or(BackupError::Integrity)?;
                    full_snapshot(id)?;
                    ids.insert(id.to_owned());
                }
            }
        }
        Ok(ids.into_iter().collect())
    }

    pub async fn apply_retention(
        &self,
        resource: &str,
        policy: &str,
        retention: &Retention,
        approved: &[String],
    ) -> Result<Vec<String>> {
        let survivors = self
            .retention_survivors(resource, policy, retention, approved)
            .await?;
        self.forget_reviewed(approved, &survivors).await
    }

    pub(crate) async fn retention_survivors(
        &self,
        resource: &str,
        policy: &str,
        retention: &Retention,
        approved: &[String],
    ) -> Result<Vec<String>> {
        if approved.is_empty()
            || approved.len() > 1000
            || approved.windows(2).any(|pair| pair[0] >= pair[1])
        {
            return Err(BackupError::Validation);
        }
        for id in approved {
            full_snapshot(id)?;
        }
        if self
            .retention_candidates(resource, policy, retention)
            .await?
            != approved
        {
            return Err(BackupError::Integrity);
        }
        let ownership = self.tags(resource, policy)?;
        let before = self.snapshots().await?;
        if !approved.iter().all(|id| {
            before.iter().any(|snapshot| {
                &snapshot.id == id && ownership.iter().all(|tag| snapshot.tags.contains(tag))
            })
        }) {
            return Err(BackupError::Ownership);
        }
        Ok(before
            .into_iter()
            .filter(|snapshot| approved.binary_search(&snapshot.id).is_err())
            .map(|snapshot| snapshot.id)
            .collect())
    }

    pub(crate) async fn forget_reviewed(
        &self,
        approved: &[String],
        survivors: &[String],
    ) -> Result<Vec<String>> {
        let mut args = vec!["forget".into(), "--".into()];
        args.extend_from_slice(approved);
        self.command(&args).await?;
        self.verify_retention_removal(approved, survivors).await?;
        Ok(approved.to_vec())
    }

    pub(crate) async fn verify_retention_removal(
        &self,
        approved: &[String],
        survivors: &[String],
    ) -> Result<()> {
        let remaining = self.snapshots().await?;
        if remaining
            .iter()
            .any(|snapshot| approved.binary_search(&snapshot.id).is_ok())
            || survivors
                .iter()
                .any(|id| !remaining.iter().any(|other| other.id == *id))
        {
            return Err(BackupError::Integrity);
        }
        self.check(false).await.map(|_| ())
    }

    pub async fn prune(&self) -> Result<()> {
        self.check(false).await?;
        self.command(&["prune".into()]).await?;
        self.check(false).await?;
        Ok(())
    }
}

pub(super) fn remove_recorded_workspace(root: &Path, workspace: &str) -> Result<()> {
    identifier(workspace)?;
    let path = root.join("workspaces").join(workspace);
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_dir() => {
            private_directory(&path)?;
            std::fs::remove_dir_all(&path).map_err(|_| BackupError::Storage)
        }
        Ok(_) => Err(BackupError::Ownership),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(BackupError::Storage),
    }
}

fn available_bytes(directory: &Path) -> Result<u128> {
    let directory = File::open(directory).map_err(|_| BackupError::Storage)?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // The live directory descriptor remains open and the OS initializes stats on success.
    if unsafe { libc::fstatvfs(directory.as_raw_fd(), stats.as_mut_ptr()) } != 0 {
        return Err(BackupError::Storage);
    }
    let stats = unsafe { stats.assume_init() };
    Ok(u128::from(stats.f_bavail) * u128::from(stats.f_frsize))
}

fn workspace_bytes(root: &Path) -> Result<u64> {
    let mut pending = vec![root.to_path_buf()];
    let mut total = 0u64;
    let mut count = 0usize;
    while let Some(path) = pending.pop() {
        for entry in std::fs::read_dir(path).map_err(|_| BackupError::Storage)? {
            let entry = entry.map_err(|_| BackupError::Storage)?;
            let metadata =
                std::fs::symlink_metadata(entry.path()).map_err(|_| BackupError::Storage)?;
            count += 1;
            if count > 100000 {
                return Err(BackupError::Limit);
            }
            if metadata.file_type().is_symlink() {
                return Err(BackupError::Integrity);
            }
            if metadata.is_dir() {
                pending.push(entry.path());
            } else {
                total = total
                    .checked_add(metadata.len())
                    .ok_or(BackupError::Limit)?;
            }
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identifiers_and_credentials_are_narrow_and_redacted() {
        assert!(identifier("../outside").is_err());
        assert!(full_snapshot("latest").is_err());
        let secret = super::super::models::Secret("never-print-this-password".into());
        assert_eq!(format!("{secret:?}"), "[REDACTED]");
        assert!(!Retention::default().validate());
    }
    #[test]
    fn refuses_symlink_ancestors() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("syscraft-backup-path-{}", uuid::Uuid::new_v4()));
        private_directory(&root).unwrap();
        std::os::unix::fs::symlink(root.join("real"), root.join("link")).unwrap();
        assert!(private_directory(&root.join("link/nested")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn portable_session_requires_s3_and_valid_source_identity() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("syscraft-portable-{}", uuid::Uuid::new_v4()));
        let repo_id = uuid::Uuid::new_v4().to_string();
        let source_identity = uuid::Uuid::new_v4().to_string();
        let local_repo = Repository {
            id: repo_id.clone(),
            destination: Destination::Local,
            password: super::super::models::Secret("p".repeat(64)),
            access_key: None,
            secret_key: None,
        };
        assert!(
            Session::open_portable(&root, &source_identity, local_repo, Limits::default()).is_err()
        );

        let s3_repo = Repository {
            id: repo_id.clone(),
            destination: Destination::S3 {
                endpoint: "https://s3.example.invalid/".into(),
                bucket: "syscraft-clones".into(),
                region: "us-east-1".into(),
            },
            password: super::super::models::Secret("p".repeat(64)),
            access_key: Some(super::super::models::Secret("ak".into())),
            secret_key: Some(super::super::models::Secret("sk".into())),
        };
        assert!(
            Session::open_portable(&root, "INVALID_UPPER", s3_repo.clone(), Limits::default())
                .is_err()
        );
        if Path::new("/usr/bin/restic").exists()
            || std::env::var_os("SYSCRAFT_RESTIC_BIN").is_some()
        {
            let session =
                Session::open_portable(&root, &source_identity, s3_repo, Limits::default())
                    .unwrap();
            assert!(session.portable);
            assert!(
                session
                    .environment
                    .get("RESTIC_REPOSITORY")
                    .unwrap()
                    .contains(&format!(
                        "{:x}/{repo_id}",
                        Sha256::digest(source_identity.as_bytes())
                    ))
            );
            drop(session);
        }
        let _ = std::fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;

    #[test]
    fn recovery_removes_only_the_recorded_private_workspace() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("syscraft-workspace-test-{}", uuid::Uuid::new_v4()));
        let wanted = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let symlink = uuid::Uuid::new_v4().to_string();
        let parent = root.join("workspaces");
        private_directory(&parent.join(&wanted)).unwrap();
        private_directory(&parent.join(&other)).unwrap();
        std::os::unix::fs::symlink(parent.join(&other), parent.join(&symlink)).unwrap();
        assert!(remove_recorded_workspace(&root, &symlink).is_err());
        assert!(remove_recorded_workspace(&root, "../").is_err());
        remove_recorded_workspace(&root, &wanted).unwrap();
        remove_recorded_workspace(&root, &wanted).unwrap();
        assert!(parent.join(other).exists());
        assert!(!parent.join(wanted).exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
