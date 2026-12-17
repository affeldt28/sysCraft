//! Verified in-place binary self-update for native systemd-managed Linux agents.
use crate::{error::ApiError, operations::Store};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use url::Url;

const MAX_UPDATE_BYTES: usize = 512 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUpdateRequest {
    pub release_tag: String,
    pub version: String,
    pub protocol_version: String,
    pub architecture: String,
    pub sha256: String,
    #[serde(default)]
    pub download_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUpdateRecord {
    pub release_tag: String,
    pub previous_version: String,
    pub target_version: String,
    pub sha256: String,
    pub status: String,
    pub recorded_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUpdateResponse {
    pub status: &'static str,
    pub previous_version: String,
    pub target_version: String,
    pub release_tag: String,
    pub sha256: String,
    pub binary_path: String,
}

fn validate_hex_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn validate_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 40
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
}

fn validate_download_url(raw: &str, allow_local: bool) -> Result<Url, ApiError> {
    let url = Url::parse(raw.trim()).map_err(|_| ApiError::Validation)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ApiError::Validation);
    }
    match url.scheme() {
        "https" => Ok(url),
        "http"
            if allow_local && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1")) =>
        {
            Ok(url)
        }
        "file" if allow_local => Ok(url),
        _ => Err(ApiError::Validation),
    }
}

pub async fn apply_update(
    store: &Store,
    req: AgentUpdateRequest,
) -> Result<AgentUpdateResponse, ApiError> {
    if req.protocol_version != crate::remote::PROTOCOL_VERSION
        || req.architecture != std::env::consts::ARCH
        || !validate_version(&req.version)
        || !validate_hex_sha256(&req.sha256)
    {
        return Err(ApiError::Validation);
    }

    let binary_path = std::env::var("SYSCRAFT_AGENT_BINARY_PATH")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or(ApiError::Forbidden)?;

    if !binary_path.is_absolute() {
        return Err(ApiError::Validation);
    }
    let Some(binary_parent) = binary_path.parent() else {
        return Err(ApiError::Validation);
    };
    if !binary_parent.exists()
        || std::fs::symlink_metadata(binary_parent)
            .map_err(|_| ApiError::Internal)?
            .file_type()
            .is_symlink()
    {
        return Err(ApiError::Forbidden);
    }

    let download_raw = req.download_url.as_deref().ok_or(ApiError::Validation)?;
    let allow_local = std::env::var("SYSCRAFT_AGENT_UPDATE_ALLOW_LOCAL").as_deref() == Ok("1");
    let url = validate_download_url(download_raw, allow_local)?;

    let state_parent = store
        .path
        .as_deref()
        .and_then(Path::parent)
        .ok_or(ApiError::Forbidden)?;
    let staging_dir = state_parent.join("updates");
    if !staging_dir.exists() {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&staging_dir)
            .map_err(|_| ApiError::Internal)?;
    }
    std::fs::set_permissions(&staging_dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|_| ApiError::Internal)?;

    let staged_path = staging_dir.join(format!("syscraft-agent-{}.staged", uuid::Uuid::new_v4()));
    let _staged_guard = TempFileGuard(Some(staged_path.clone()));
    let actual_sha = download_and_hash(&url, &staged_path).await?;
    if actual_sha != req.sha256 {
        return Err(ApiError::Conflict);
    }

    std::fs::set_permissions(&staged_path, std::fs::Permissions::from_mode(0o755))
        .map_err(|_| ApiError::Internal)?;

    // Verify the staged executable runs cleanly and reports the expected version.
    let version_out = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::process::Command::new(&staged_path)
            .arg("--version")
            .env_clear()
            .output(),
    )
    .await
    .map_err(|_| ApiError::Timeout)?
    .map_err(|_| ApiError::Conflict)?;
    if !version_out.status.success() {
        return Err(ApiError::Conflict);
    }
    let version_stdout = String::from_utf8_lossy(&version_out.stdout);
    let expected_prefix = format!("syscraft-agent {} ", req.version);
    if !version_stdout.starts_with(&expected_prefix) {
        return Err(ApiError::Conflict);
    }

    // Back up current binary to <binary>.previous before atomic replacement.
    let backup_path = PathBuf::from(format!("{}.previous", binary_path.display()));
    if binary_path.exists() {
        std::fs::copy(&binary_path, &backup_path).map_err(|_| ApiError::Internal)?;
        let _ = std::fs::set_permissions(&backup_path, std::fs::Permissions::from_mode(0o755));
    }

    let install_tmp = binary_parent.join(format!(".syscraft-agent.next.{}", std::process::id()));
    let mut install_guard = TempFileGuard(Some(install_tmp.clone()));
    std::fs::copy(&staged_path, &install_tmp).map_err(|_| ApiError::Internal)?;
    std::fs::set_permissions(&install_tmp, std::fs::Permissions::from_mode(0o755))
        .map_err(|_| ApiError::Internal)?;
    std::fs::rename(&install_tmp, &binary_path).map_err(|_| ApiError::Internal)?;
    install_guard.disarm();

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let auto_restart = std::env::var("SYSCRAFT_AGENT_AUTO_RESTART").as_deref() == Ok("1");
    let status = if auto_restart {
        "restarting"
    } else {
        "staged_restart_required"
    };

    {
        let mut journal = store.journal.lock().await;
        journal.agent_updates.push(AgentUpdateRecord {
            release_tag: req.release_tag.clone(),
            previous_version: env!("CARGO_PKG_VERSION").to_string(),
            target_version: req.version.clone(),
            sha256: req.sha256.clone(),
            status: status.to_string(),
            recorded_at: now_secs,
        });
        if journal.agent_updates.len() > 50 {
            let drain = journal.agent_updates.len() - 50;
            journal.agent_updates.drain(0..drain);
        }
        store.save(&journal).await?;
    }

    tracing::info!(
        component = "syscraft-agent",
        release_tag = %req.release_tag,
        target_version = %req.version,
        status = %status,
        "agent binary updated"
    );

    if auto_restart {
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(250)).await;
            std::process::exit(0);
        });
    }

    Ok(AgentUpdateResponse {
        status,
        previous_version: env!("CARGO_PKG_VERSION").to_string(),
        target_version: req.version,
        release_tag: req.release_tag,
        sha256: req.sha256,
        binary_path: binary_path.display().to_string(),
    })
}

async fn download_and_hash(url: &Url, dest: &Path) -> Result<String, ApiError> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dest)
        .map_err(|_| ApiError::Internal)?;

    let mut hasher = Sha256::new();
    let mut total: usize = 0;

    if url.scheme() == "file" {
        let src_path = url.to_file_path().map_err(|_| ApiError::Validation)?;
        let bytes = tokio::fs::read(&src_path)
            .await
            .map_err(|_| ApiError::Conflict)?;
        if bytes.is_empty() || bytes.len() > MAX_UPDATE_BYTES {
            return Err(ApiError::Conflict);
        }
        hasher.update(&bytes);
        file.write_all(&bytes).map_err(|_| ApiError::Internal)?;
    } else {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| ApiError::Internal)?;
        let resp = client
            .get(url.as_str())
            .send()
            .await
            .map_err(|_| ApiError::Conflict)?;
        if !resp.status().is_success() {
            return Err(ApiError::Conflict);
        }
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ApiError::Conflict)?;
            total = total.saturating_add(chunk.len());
            if total > MAX_UPDATE_BYTES {
                return Err(ApiError::Conflict);
            }
            hasher.update(&chunk);
            file.write_all(&chunk).map_err(|_| ApiError::Internal)?;
        }
        if total == 0 {
            return Err(ApiError::Conflict);
        }
    }

    file.sync_all().map_err(|_| ApiError::Internal)?;
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>())
}

struct TempFileGuard(Option<PathBuf>);

impl TempFileGuard {
    fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    static ENV_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn rejects_unconfigured_binary_path_and_checksum_mismatch() {
        let _guard = ENV_LOCK.lock().await;
        let dir =
            std::env::temp_dir().join(format!("syscraft-updater-test-{}", uuid::Uuid::new_v4()));
        let state = dir.join("operations.json");
        let store = Store::open("a".repeat(64), "id-upd".into(), state)
            .await
            .unwrap();

        unsafe {
            std::env::remove_var("SYSCRAFT_AGENT_BINARY_PATH");
        }
        let res = apply_update(
            &store,
            AgentUpdateRequest {
                release_tag: "v1.0.0-rc.1".into(),
                version: "1.0.0-rc.1".into(),
                protocol_version: crate::remote::PROTOCOL_VERSION.into(),
                architecture: std::env::consts::ARCH.into(),
                sha256: "a".repeat(64),
                download_url: Some("https://example.invalid/agent".into()),
            },
        )
        .await;
        assert!(matches!(res, Err(ApiError::Forbidden)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cleans_up_staged_file_on_checksum_mismatch() {
        let _guard = ENV_LOCK.lock().await;
        let dir =
            std::env::temp_dir().join(format!("syscraft-updater-clean-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = dir.join("operations.json");
        let target_bin = dir.join("syscraft-agent");
        std::fs::write(&target_bin, b"existing").unwrap();
        let source_bin = dir.join("candidate-agent");
        std::fs::write(&source_bin, b"new-binary-payload").unwrap();
        let store = Store::open("a".repeat(64), "id-upd2".into(), state)
            .await
            .unwrap();
        unsafe {
            std::env::set_var("SYSCRAFT_AGENT_BINARY_PATH", &target_bin);
            std::env::set_var("SYSCRAFT_AGENT_UPDATE_ALLOW_LOCAL", "1");
        }
        let res = apply_update(
            &store,
            AgentUpdateRequest {
                release_tag: "v1.0.0-rc.3".into(),
                version: "1.0.0-rc.3".into(),
                protocol_version: crate::remote::PROTOCOL_VERSION.into(),
                architecture: std::env::consts::ARCH.into(),
                sha256: "0".repeat(64),
                download_url: Some(format!("file://{}", source_bin.display())),
            },
        )
        .await;
        unsafe {
            std::env::remove_var("SYSCRAFT_AGENT_BINARY_PATH");
            std::env::remove_var("SYSCRAFT_AGENT_UPDATE_ALLOW_LOCAL");
        }
        assert!(matches!(res, Err(ApiError::Conflict)));
        let staging_entries: Vec<_> = std::fs::read_dir(dir.join("updates")).unwrap().collect();
        assert!(
            staging_entries.is_empty(),
            "expected staged files to be removed on failure"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
