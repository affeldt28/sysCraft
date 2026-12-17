//! Provider-agnostic Git deployment engine: isolated clone, isolated build, health-checked swap, and rollback.
use crate::{
    backup::docker_stream,
    docker::{connect, docker_error},
    error::ApiError,
    hosting::{
        Php, Runtime, WebsiteRecord, WebsiteSpec, attach_shared, component, config, exec, hostname,
        label_name, resource, start, upload_with_mode,
    },
    mutations::{model, verify},
    operations::{Action, Journal, Operation, Owned, Store, image},
};
use bollard::{Docker, query_parameters::*};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    net::IpAddr,
    path::{Component, Path, PathBuf},
};

const GIT_CLONE_IMAGE: &str = "alpine/git:2.47.2";
const STATIC_RUNTIME_IMAGE: &str = "nginx:1.27-alpine";
const MAX_LOG_BYTES: usize = 65_536;
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const BUILD_TIMEOUT_SECS: u64 = 300;
const CLONE_TIMEOUT_SECS: u64 = 120;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitCredentialSpec {
    pub auth_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_private_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_known_hosts: Option<String>,
}

impl std::fmt::Debug for GitCredentialSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GitCredentialSpec")
            .field("auth_type", &self.auth_type)
            .field("username", &self.username)
            .field("credentials", &"[REDACTED]")
            .finish()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GitDeploySpec {
    pub server_id: String,
    pub command: String,
    pub deployment_id: String,
    pub hostnames: Vec<String>,
    pub repository_url: String,
    pub branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit_sha: Option<String>,
    pub build_strategy: String,
    pub root_directory: String,
    pub build_image: String,
    pub build_command: String,
    pub output_directory: String,
    pub dockerfile_path: String,
    pub port: u16,
    pub cpu_cores: f64,
    pub memory_mib: u32,
    pub restart_policy: String,
    #[serde(default)]
    pub env_vars: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<GitCredentialSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rollback_image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rollback_digest: Option<String>,
    #[serde(default)]
    pub runtime: Option<Runtime>,
}

impl GitDeploySpec {
    pub fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        if uuid::Uuid::parse_str(&self.server_id).is_err()
            || uuid::Uuid::parse_str(&self.deployment_id).is_err()
            || op.project_id != op.resource_id
            || !["deploy", "rollback"].contains(&self.command.as_str())
            || self.hostnames.is_empty()
            || self.hostnames.len() > 50
            || self.hostnames.iter().any(|h| !hostname(h))
            || !validate_git_url(&self.repository_url)
            || !validate_ref(&self.branch)
            || self.tag.as_deref().is_some_and(|v| !validate_ref(v))
            || self.commit_sha.as_deref().is_some_and(|v| !valid_sha(v))
            || !["static", "dockerfile"].contains(&self.build_strategy.as_str())
            || !relative_path(&self.root_directory)
            || !relative_path(&self.output_directory)
            || !relative_path(&self.dockerfile_path)
            || !image(&self.build_image)
            || self.build_command.is_empty()
            || self.build_command.len() > 2000
            || self.build_command.contains(['\0', '\n', '\r'])
            || self.port == 0
            || !self.cpu_cores.is_finite()
            || !(0.1..=16.).contains(&self.cpu_cores)
            || !(256..=16384).contains(&self.memory_mib)
            || !["no", "always", "on-failure", "unless-stopped"]
                .contains(&self.restart_policy.as_str())
            || self.env_vars.len() > 64
            || self.env_vars.iter().any(|(k, v)| {
                k.is_empty()
                    || k.len() > 64
                    || !k
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                    || k.bytes().next().is_none_or(|b| !b.is_ascii_uppercase())
                    || v.len() > 8192
                    || v.contains('\0')
            })
        {
            return Err(ApiError::Validation);
        }

        if let Some(cred) = &self.credential {
            match cred.auth_type.as_str() {
                "none" => {}
                "https_token" => {
                    let tok = cred.token.as_deref().ok_or(ApiError::Validation)?;
                    if tok.len() < 4 || tok.len() > 4096 || tok.contains(['\0', '\n', '\r']) {
                        return Err(ApiError::Validation);
                    }
                    if let Some(user) = &cred.username
                        && (user.is_empty()
                            || user.len() > 100
                            || !user
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"._@-".contains(&b)))
                    {
                        return Err(ApiError::Validation);
                    }
                }
                "ssh_key" => {
                    let key = cred
                        .ssh_private_key
                        .as_deref()
                        .ok_or(ApiError::Validation)?;
                    if key.len() < 32
                        || key.len() > 16384
                        || key.contains('\0')
                        || !key.contains("PRIVATE KEY")
                    {
                        return Err(ApiError::Validation);
                    }
                    if let Some(kh) = &cred.ssh_known_hosts
                        && (kh.len() > 16384 || kh.contains('\0'))
                    {
                        return Err(ApiError::Validation);
                    }
                }
                _ => return Err(ApiError::Validation),
            }
        }

        if self.command == "rollback" {
            let img = self.rollback_image.as_deref().ok_or(ApiError::Validation)?;
            let expected_prefix = format!("syscraft-git-{}:", op.resource_id.replace('-', ""));
            if !img.starts_with(&expected_prefix) || !image(img) {
                return Err(ApiError::Validation);
            }
        }
        Ok(())
    }

    fn secrets(&self) -> Vec<&str> {
        let mut out = Vec::new();
        if let Some(cred) = &self.credential {
            if let Some(tok) = cred.token.as_deref() {
                out.push(tok);
            }
            if let Some(key) = cred.ssh_private_key.as_deref() {
                out.push(key);
            }
        }
        for value in self.env_vars.values() {
            if value.len() >= 6 {
                out.push(value.as_str());
            }
        }
        out
    }

    fn resolved_runtime(&self) -> Runtime {
        self.runtime.clone().unwrap_or_else(|| Runtime {
            r#type: if self.build_strategy == "static" {
                "git-static".into()
            } else {
                "git-docker".into()
            },
            version_policy: "stable".into(),
            php: Php {
                version: "8.4".into(),
                memory_mib: 128,
                upload_mib: 64,
                execution_seconds: 60,
                opcache: true,
            },
            cpu_cores: self.cpu_cores,
            memory_mib: self.memory_mib,
            restart_policy: self.restart_policy.clone(),
            github: None,
            git: Some(json!({
                "repositoryUrl": self.repository_url,
                "branch": self.branch,
                "tag": self.tag,
                "commitSha": self.commit_sha,
                "buildStrategy": self.build_strategy,
                "rootDirectory": self.root_directory,
                "buildImage": self.build_image,
                "buildCommand": self.build_command,
                "outputDirectory": self.output_directory,
                "dockerfilePath": self.dockerfile_path,
                "port": self.port,
            })),
        })
    }
}

pub fn relative_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 200
        && !path.starts_with('/')
        && path.split('/').all(|p| {
            p == "."
                || (!p.is_empty()
                    && p != ".."
                    && p.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)))
        })
}

pub fn validate_ref(reference: &str) -> bool {
    !reference.is_empty()
        && reference.len() <= 200
        && !reference.starts_with('-')
        && !reference.contains("..")
        && !reference.contains("@{")
        && !reference.ends_with(".lock")
        && reference
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))
}

fn valid_sha(value: &str) -> bool {
    (7..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn is_disallowed_git_host(raw: &str) -> bool {
    let host = raw
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".home.arpa")
    {
        return true;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                let octets = v4.octets();
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_broadcast()
                    || v4.is_multicast()
                    || (octets[0] == 100 && (64..=127).contains(&octets[1]))
            }
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6.is_multicast()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00
                    || (v6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
    }
    false
}

pub fn validate_git_url(raw: &str) -> bool {
    if raw.len() < 10
        || raw.len() > 500
        || raw.starts_with('-')
        || raw.bytes().any(|b| b.is_ascii_whitespace() || b == 0)
        || raw.contains("..")
        || raw.contains('\\')
    {
        return false;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("file://")
        || lower.starts_with("ext::")
        || lower.starts_with("fd::")
        || lower.starts_with("git://")
        || lower.starts_with("http://")
    {
        return false;
    }
    if lower.starts_with("https://") || lower.starts_with("ssh://") {
        let Ok(parsed) = url::Url::parse(raw) else {
            return false;
        };
        if parsed.scheme() == "https" {
            if !parsed.username().is_empty() || parsed.password().is_some() {
                return false;
            }
        } else if parsed.password().is_some()
            || (!parsed.username().is_empty()
                && !parsed
                    .username()
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)))
        {
            return false;
        }
        if parsed.query().is_some() || parsed.fragment().is_some() {
            return false;
        }
        let Some(host) = parsed.host_str() else {
            return false;
        };
        if is_disallowed_git_host(host) {
            return false;
        }
        let segments: Vec<_> = parsed.path().split('/').filter(|s| !s.is_empty()).collect();
        return !segments.is_empty()
            && !segments
                .iter()
                .any(|s| *s == "." || *s == ".." || s.starts_with('-'));
    }
    if let Some((user_host, path_part)) = raw.split_once(':')
        && let Some((user_part, host_part)) = user_host.split_once('@')
    {
        return !user_part.is_empty()
            && user_part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && !host_part.is_empty()
            && host_part.contains('.')
            && !host_part.starts_with('-')
            && !is_disallowed_git_host(host_part)
            && !path_part.is_empty()
            && !path_part.starts_with('/')
            && !path_part.starts_with('-')
            && path_part
                .split('/')
                .all(|s| !s.is_empty() && s != "." && s != "..");
    }
    false
}

pub fn scrub_secrets(raw: &str, secrets: &[&str]) -> String {
    let mut output = raw.to_owned();
    for secret in secrets {
        if secret.len() >= 4 {
            output = output.replace(secret, "[REDACTED]");
        }
    }
    if let Some(start_marker) = output.find("-----BEGIN ")
        && let Some(end_rel) = output[start_marker..].find("-----END ")
        && let Some(tail) = output[start_marker + end_rel..].find("-----")
    {
        let end_idx = start_marker + end_rel + tail + 5;
        output.replace_range(start_marker..end_idx, "[REDACTED PRIVATE KEY]");
    }
    truncate_utf8(output, MAX_LOG_BYTES)
}

fn truncate_utf8(mut text: String, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text
}

struct BuildWorkspace(PathBuf);

impl Drop for BuildWorkspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn ensure_image(docker: &Docker, reference: &str) -> Result<(), ApiError> {
    if docker.inspect_image(reference).await.is_ok() {
        return Ok(());
    }
    let mut stream = docker.create_image(
        Some(CreateImageOptions {
            from_image: Some(reference.into()),
            ..Default::default()
        }),
        None,
        None,
    );
    while let Some(item) = stream.next().await {
        let item = item.map_err(docker_error)?;
        if item.error_detail.is_some() {
            return Err(ApiError::Conflict);
        }
    }
    Ok(())
}

async fn remove_container_force(docker: &Docker, id_or_name: &str) {
    let _ = docker
        .stop_container(
            id_or_name,
            Some(StopContainerOptions {
                t: Some(5),
                ..Default::default()
            }),
        )
        .await;
    let _ = docker
        .remove_container(
            id_or_name,
            Some(RemoveContainerOptions {
                force: true,
                v: true,
                ..Default::default()
            }),
        )
        .await;
}

fn pack_tar_directory(src_dir: &Path, tar_path: &Path, exclude_git: bool) -> Result<(), ApiError> {
    let canonical_root = std::fs::canonicalize(src_dir).map_err(|_| ApiError::Validation)?;
    let out_file = std::fs::File::create(tar_path).map_err(|_| ApiError::Internal)?;
    let mut builder = tar::Builder::new(out_file);
    builder.follow_symlinks(false);
    append_dir_recursive(&mut builder, &canonical_root, Path::new(""), exclude_git)?;
    builder.finish().map_err(|_| ApiError::Internal)?;
    Ok(())
}

fn append_dir_recursive(
    builder: &mut tar::Builder<std::fs::File>,
    root: &Path,
    rel: &Path,
    exclude_git: bool,
) -> Result<(), ApiError> {
    let current = root.join(rel);
    for entry in std::fs::read_dir(&current).map_err(|_| ApiError::Internal)? {
        let entry = entry.map_err(|_| ApiError::Internal)?;
        let name = entry.file_name();
        if exclude_git && name == ".git" {
            continue;
        }
        let child_rel = rel.join(&name);
        let full = root.join(&child_rel);
        let meta = std::fs::symlink_metadata(&full).map_err(|_| ApiError::Internal)?;
        if meta.file_type().is_symlink() {
            let target = std::fs::canonicalize(&full).map_err(|_| ApiError::Forbidden)?;
            if !target.starts_with(root) {
                return Err(ApiError::Forbidden);
            }
            continue;
        }
        if meta.is_dir() {
            builder
                .append_dir(&child_rel, &full)
                .map_err(|_| ApiError::Internal)?;
            append_dir_recursive(builder, root, &child_rel, exclude_git)?;
        } else if meta.is_file() {
            let mut f = std::fs::File::open(&full).map_err(|_| ApiError::Internal)?;
            builder
                .append_file(&child_rel, &mut f)
                .map_err(|_| ApiError::Internal)?;
        }
    }
    Ok(())
}

fn unpack_safe_tar(tar_path: &Path, dest_dir: &Path, max_bytes: u64) -> Result<(), ApiError> {
    std::fs::create_dir_all(dest_dir).map_err(|_| ApiError::Internal)?;
    let file = std::fs::File::open(tar_path).map_err(|_| ApiError::Internal)?;
    let mut archive = tar::Archive::new(file);
    let mut total_bytes: u64 = 0;
    for item in archive.entries().map_err(|_| ApiError::Conflict)? {
        let mut entry = item.map_err(|_| ApiError::Conflict)?;
        let entry_type = entry.header().entry_type();
        if entry_type.is_symlink() || entry_type.is_hard_link() {
            return Err(ApiError::Forbidden);
        }
        let rel = entry.path().map_err(|_| ApiError::Conflict)?.into_owned();
        if rel.is_absolute()
            || rel.components().any(|c| {
                matches!(
                    c,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(ApiError::Forbidden);
        }
        if entry_type.is_file() {
            total_bytes = total_bytes
                .checked_add(entry.header().size().map_err(|_| ApiError::Conflict)?)
                .ok_or(ApiError::Conflict)?;
            if total_bytes > max_bytes {
                return Err(ApiError::Conflict);
            }
        }
        if entry_type.is_dir() || entry_type.is_file() {
            let out_path = dest_dir.join(&rel);
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|_| ApiError::Internal)?;
            }
            if entry_type.is_dir() {
                std::fs::create_dir_all(&out_path).map_err(|_| ApiError::Internal)?;
            } else {
                entry.unpack(&out_path).map_err(|_| ApiError::Internal)?;
            }
        }
    }
    Ok(())
}

struct DeployReceiptMeta<'a> {
    commit_sha: Option<&'a str>,
    image_tag: Option<&'a str>,
    image_digest: Option<&'a str>,
    build_status: &'a str,
    deployment_status: &'a str,
    log_excerpt: &'a str,
}

async fn update_receipt_metadata(store: &Store, op_id: &str, meta: DeployReceiptMeta<'_>) {
    let mut journal = store.journal.lock().await;
    if let Some(receipt) = journal.operations.get_mut(op_id) {
        receipt.result = Some(json!({
            "commit_sha": meta.commit_sha,
            "image_tag": meta.image_tag,
            "image_digest": meta.image_digest,
            "build_status": meta.build_status,
            "deployment_status": meta.deployment_status,
            "log_excerpt": meta.log_excerpt,
        }));
    }
    let _ = store.save(&journal).await;
}

async fn isolated_clone(
    docker: &Docker,
    spec: &GitDeploySpec,
    workspace: &Path,
) -> Result<(PathBuf, String, String), ApiError> {
    ensure_image(docker, GIT_CLONE_IMAGE).await?;
    let name = format!("syscraft-clone-{}", uuid::Uuid::new_v4());
    let created = docker
        .create_container(
            Some(CreateContainerOptions {
                name: Some(name.clone()),
                ..Default::default()
            }),
            model(json!({
                "Image": GIT_CLONE_IMAGE,
                "Entrypoint": ["sleep", "300"],
                "Env": ["GIT_TERMINAL_PROMPT=0", "HOME=/tmp"],
                "HostConfig": {
                    "Privileged": false,
                    "CapDrop": ["ALL"],
                    "SecurityOpt": ["no-new-privileges:true"],
                    "Memory": 536_870_912_i64,
                    "NanoCpus": 1_000_000_000_i64,
                    "PidsLimit": 64
                }
            }))?,
        )
        .await
        .map_err(docker_error)?;
    let cid = created.id;

    let outcome: Result<(PathBuf, String, String), ApiError> = async {
        docker
            .start_container(&cid, None::<StartContainerOptions>)
            .await
            .map_err(docker_error)?;
        let mut env = vec!["GIT_TERMINAL_PROMPT=0".to_string()];
        if let Some(cred) = &spec.credential {
            match cred.auth_type.as_str() {
                "https_token" => {
                    if let Some(token) = &cred.token {
                        let askpass = format!(
                            "#!/bin/sh\ncase \"$1\" in\n*Username*) printf '%s\\n' '{}' ;;\n*) printf '%s\\n' '{}' ;;\nesac\n",
                            cred.username.as_deref().unwrap_or("x-access-token").replace('\'', ""),
                            token.replace('\'', "'\\''")
                        );
                        upload_with_mode(
                            docker,
                            &cid,
                            "/tmp",
                            "askpass.sh",
                            askpass.as_bytes(),
                            0o700,
                            (0, 0),
                        )
                        .await?;
                        env.push("GIT_ASKPASS=/tmp/askpass.sh".into());
                    }
                }
                "ssh_key" => {
                    if let Some(key) = &cred.ssh_private_key {
                        exec(
                            docker,
                            &cid,
                            vec!["mkdir".into(), "-p".into(), "/tmp/ssh".into()],
                            vec![],
                            None,
                        )
                        .await?;
                        upload_with_mode(
                            docker,
                            &cid,
                            "/tmp/ssh",
                            "id_deploy",
                            key.as_bytes(),
                            0o600,
                            (0, 0),
                        )
                        .await?;
                        if let Some(kh) = cred.ssh_known_hosts.as_deref().filter(|v| !v.is_empty()) {
                            upload_with_mode(
                                docker,
                                &cid,
                                "/tmp/ssh",
                                "known_hosts",
                                kh.as_bytes(),
                                0o644,
                                (0, 0),
                            )
                            .await?;
                            env.push(
                                "GIT_SSH_COMMAND=ssh -i /tmp/ssh/id_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=/tmp/ssh/known_hosts -o StrictHostKeyChecking=yes".into(),
                            );
                        } else {
                            env.push(
                                "GIT_SSH_COMMAND=ssh -i /tmp/ssh/id_deploy -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new".into(),
                            );
                        }
                    }
                }
                _ => {}
            }
        }

        let target_ref = spec.tag.as_deref().unwrap_or(&spec.branch);
        let clone_out = tokio::time::timeout(
            std::time::Duration::from_secs(CLONE_TIMEOUT_SECS),
            exec(
                docker,
                &cid,
                vec![
                    "git".into(),
                    "clone".into(),
                    "--depth".into(),
                    "1".into(),
                    "--branch".into(),
                    target_ref.into(),
                    "--single-branch".into(),
                    "--".into(),
                    spec.repository_url.clone(),
                    "/tmp/repo".into(),
                ],
                env.clone(),
                None,
            ),
        )
        .await
        .map_err(|_| ApiError::Timeout)??;

        if let Some(sha) = &spec.commit_sha {
            exec(
                docker,
                &cid,
                vec![
                    "git".into(),
                    "-C".into(),
                    "/tmp/repo".into(),
                    "fetch".into(),
                    "--depth".into(),
                    "1".into(),
                    "origin".into(),
                    sha.clone(),
                ],
                env.clone(),
                None,
            )
            .await?;
            exec(
                docker,
                &cid,
                vec![
                    "git".into(),
                    "-C".into(),
                    "/tmp/repo".into(),
                    "checkout".into(),
                    sha.clone(),
                ],
                env,
                None,
            )
            .await?;
        }

        let resolved_sha = exec(
            docker,
            &cid,
            vec![
                "git".into(),
                "-C".into(),
                "/tmp/repo".into(),
                "rev-parse".into(),
                "HEAD".into(),
            ],
            vec![],
            None,
        )
        .await?
        .trim()
        .to_owned();

        if !valid_sha(&resolved_sha) {
            return Err(ApiError::Conflict);
        }

        // Remove credentials and .git metadata inside container before extracting workspace.
        let _ = exec(
            docker,
            &cid,
            vec![
                "rm".into(),
                "-rf".into(),
                "/tmp/askpass.sh".into(),
                "/tmp/ssh".into(),
                "/tmp/repo/.git".into(),
            ],
            vec![],
            None,
        )
        .await;

        let tar_path = workspace.join("repo.tar");
        docker_stream::archive(docker, &cid, "/tmp/repo", &tar_path, MAX_ARCHIVE_BYTES).await?;
        let extracted = workspace.join("repo");
        let tp = tar_path.clone();
        let ex = extracted.clone();
        tokio::task::spawn_blocking(move || unpack_safe_tar(&tp, &ex, MAX_ARCHIVE_BYTES))
            .await
            .map_err(|_| ApiError::Internal)??;
        let repo_root = extracted.join("repo");
        let canonical_base = if repo_root.is_dir() {
            repo_root
        } else {
            extracted
        };
        Ok((canonical_base, resolved_sha, clone_out))
    }
    .await;

    remove_container_force(docker, &cid).await;
    outcome
}

async fn isolated_static_build(
    docker: &Docker,
    spec: &GitDeploySpec,
    repo_root: &Path,
    workspace: &Path,
    image_tag: &str,
) -> Result<(String, String, Option<String>), ApiError> {
    let sub_root = if spec.root_directory == "." {
        repo_root.to_path_buf()
    } else {
        repo_root.join(&spec.root_directory)
    };
    let canonical_repo = std::fs::canonicalize(repo_root).map_err(|_| ApiError::Validation)?;
    let canonical_sub = std::fs::canonicalize(&sub_root).map_err(|_| ApiError::Validation)?;
    if !canonical_sub.starts_with(&canonical_repo) || !canonical_sub.is_dir() {
        return Err(ApiError::Forbidden);
    }

    ensure_image(docker, &spec.build_image).await?;
    ensure_image(docker, STATIC_RUNTIME_IMAGE).await?;

    let src_tar = workspace.join("static-src.tar");
    let cs = canonical_sub.clone();
    let st = src_tar.clone();
    tokio::task::spawn_blocking(move || pack_tar_directory(&cs, &st, true))
        .await
        .map_err(|_| ApiError::Internal)??;

    let cid = docker
        .create_container(
            Some(CreateContainerOptions {
                name: Some(format!("syscraft-build-{}", uuid::Uuid::new_v4())),
                ..Default::default()
            }),
            model(json!({
                "Image": spec.build_image,
                "Entrypoint": ["sleep", "360"],
                "WorkingDir": "/src",
                "HostConfig": {
                    "Privileged": false,
                    "CapDrop": ["ALL"],
                    "SecurityOpt": ["no-new-privileges:true"],
                    "Memory": i64::from(spec.memory_mib.min(2048)) * 1024 * 1024,
                    "NanoCpus": (spec.cpu_cores * 1_000_000_000.0) as i64,
                    "PidsLimit": 128
                }
            }))?,
        )
        .await
        .map_err(docker_error)?
        .id;

    let dist_dir = workspace.join("dist");
    let build_log_res: Result<String, ApiError> = async {
        docker
            .start_container(&cid, None::<StartContainerOptions>)
            .await
            .map_err(docker_error)?;
        exec(
            docker,
            &cid,
            vec!["mkdir".into(), "-p".into(), "/src".into()],
            vec![],
            None,
        )
        .await?;
        docker_stream::upload_archive(docker, &cid, "/src", &src_tar).await?;
        let out = tokio::time::timeout(
            std::time::Duration::from_secs(BUILD_TIMEOUT_SECS),
            exec(
                docker,
                &cid,
                vec!["sh".into(), "-c".into(), spec.build_command.clone()],
                vec![],
                None,
            ),
        )
        .await
        .map_err(|_| ApiError::Timeout)??;
        let out_tar = workspace.join("dist.tar");
        let container_output = format!("/src/{}", spec.output_directory.trim_start_matches("./"));
        docker_stream::archive(docker, &cid, &container_output, &out_tar, MAX_ARCHIVE_BYTES)
            .await?;
        let dd = dist_dir.clone();
        tokio::task::spawn_blocking(move || unpack_safe_tar(&out_tar, &dd, MAX_ARCHIVE_BYTES))
            .await
            .map_err(|_| ApiError::Internal)??;
        Ok(out)
    }
    .await;
    remove_container_force(docker, &cid).await;
    let build_logs = build_log_res?;

    // Assemble runtime context cleanly into immutable nginx image.
    let runtime_ctx = workspace.join("nginx-ctx");
    let html_dir = runtime_ctx.join("html");
    std::fs::create_dir_all(&html_dir).map_err(|_| ApiError::Internal)?;
    let out_basename = Path::new(&spec.output_directory)
        .file_name()
        .map(|s| dist_dir.join(s))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| dist_dir.clone());
    copy_dir_all(&out_basename, &html_dir)?;

    let nginx_conf = format!(
        "server {{\n    listen {};\n    server_name _;\n    root /usr/share/nginx/html;\n    index index.html index.htm;\n    location / {{\n        try_files $uri $uri/ /index.html =404;\n    }}\n}}\n",
        spec.port
    );
    std::fs::write(runtime_ctx.join("default.conf"), nginx_conf).map_err(|_| ApiError::Internal)?;
    let dockerfile = format!(
        "FROM {STATIC_RUNTIME_IMAGE}\nCOPY default.conf /etc/nginx/conf.d/default.conf\nCOPY html /usr/share/nginx/html\nEXPOSE {}\n",
        spec.port
    );
    std::fs::write(runtime_ctx.join("Dockerfile"), dockerfile).map_err(|_| ApiError::Internal)?;

    let (digest, img_logs) = docker_build_context(
        docker,
        &runtime_ctx,
        "Dockerfile",
        image_tag,
        spec.memory_mib,
    )
    .await?;
    Ok((format!("{build_logs}\n{img_logs}"), digest, None))
}

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), ApiError> {
    std::fs::create_dir_all(dst).map_err(|_| ApiError::Internal)?;
    for entry in std::fs::read_dir(src).map_err(|_| ApiError::Internal)? {
        let entry = entry.map_err(|_| ApiError::Internal)?;
        let ty = entry.file_type().map_err(|_| ApiError::Internal)?;
        if ty.is_symlink() {
            return Err(ApiError::Forbidden);
        }
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_all(&entry.path(), &target)?;
        } else if ty.is_file() {
            std::fs::copy(entry.path(), target).map_err(|_| ApiError::Internal)?;
        }
    }
    Ok(())
}

async fn docker_build_context(
    docker: &Docker,
    context_dir: &Path,
    dockerfile: &str,
    image_tag: &str,
    memory_mib: u32,
) -> Result<(String, String), ApiError> {
    let tar_path = context_dir.with_extension("context.tar");
    let cd = context_dir.to_path_buf();
    let tp = tar_path.clone();
    tokio::task::spawn_blocking(move || pack_tar_directory(&cd, &tp, true))
        .await
        .map_err(|_| ApiError::Internal)??;

    let bytes = tokio::fs::read(&tar_path)
        .await
        .map_err(|_| ApiError::Internal)?;
    let _ = tokio::fs::remove_file(&tar_path).await;

    let mut stream = docker.build_image(
        BuildImageOptions {
            dockerfile: dockerfile.into(),
            t: Some(image_tag.into()),
            rm: true,
            forcerm: true,
            pull: Some("false".into()),
            memory: Some(
                i32::try_from(i64::from(memory_mib.min(2047)) * 1024 * 1024).unwrap_or(i32::MAX),
            ),
            ..Default::default()
        },
        None,
        Some(bollard::body_full(bytes.into())),
    );

    let mut logs = String::new();
    while let Some(item) = stream.next().await {
        let info = item.map_err(docker_error)?;
        if let Some(s) = info.stream {
            logs.push_str(&s);
        }
        if let Some(err) = info.error_detail {
            if let Some(msg) = err.message {
                logs.push_str(&msg);
                logs.push('\n');
            }
            return Err(ApiError::Conflict);
        }
        if logs.len() > MAX_LOG_BYTES * 2 {
            logs = truncate_utf8(logs, MAX_LOG_BYTES);
        }
    }
    let inspected = docker
        .inspect_image(image_tag)
        .await
        .map_err(docker_error)?;
    let digest = inspected
        .repo_digests
        .and_then(|d| d.first().cloned())
        .or(inspected.id)
        .unwrap_or_else(|| image_tag.into());
    Ok((digest, logs))
}

async fn ensure_site_network_and_proxy(
    store: &Store,
    op: &Operation,
    spec: &GitDeploySpec,
) -> Result<(Owned, Owned), ApiError> {
    let shared = &spec.server_id;
    let http_port = crate::proxy::http_port(
        store,
        shared,
        std::env::var("SYSCRAFT_HOSTING_HTTP_PORT")
            .unwrap_or_else(|_| "8080".into())
            .parse::<u16>()
            .unwrap_or(8080),
    )
    .await?;
    let proxy = crate::proxy::ensure(
        store,
        op,
        shared,
        &crate::proxy::Settings {
            http_port,
            https_port: std::env::var("SYSCRAFT_HOSTING_HTTPS_PORT")
                .unwrap_or_else(|_| "8443".into())
                .parse::<u16>()
                .unwrap_or(8443),
            access_logs: false,
            acme: None,
        },
    )
    .await?;
    let network = resource(
        store,
        op,
        &op.resource_id,
        "network",
        Action::NetworkCreate {
            name: label_name(&op.resource_id, "network"),
        },
    )
    .await?;
    attach_shared(&connect()?, store, &network, &proxy).await?;
    Ok((proxy, network))
}

async fn start_and_verify_revision(
    docker: &Docker,
    store: &Store,
    op: &Operation,
    spec: &GitDeploySpec,
    network: &Owned,
    image_tag: &str,
    rev_id: &str,
) -> Result<(Owned, String), ApiError> {
    let short_rev = rev_id.replace('-', "");
    let container_name = format!(
        "syscraft-git-{}-{}",
        &op.resource_id.replace('-', "")[..12],
        &short_rev[..12]
    );
    let mut cfg = config(
        container_name.clone(),
        image_tag.into(),
        spec.env_vars.clone(),
        vec![],
        vec![network.resource_id.clone()],
        spec.memory_mib,
        spec.cpu_cores,
    );
    cfg.restart_policy = spec.restart_policy.clone();

    let rev_role = format!("app-rev-{}", &short_rev[..12]);
    let rev_resource_id = component(&op.resource_id, &rev_role);
    let rev_owned = resource(
        store,
        op,
        &op.resource_id,
        &rev_role,
        Action::ContainerCreate {
            config: Box::new(cfg),
        },
    )
    .await?;
    start(docker, store, &rev_owned).await?;

    // Probe HTTP health inside the newly started revision container BEFORE cutting over Traefik.
    let probe_res: Result<(), ApiError> = async {
        for _ in 0..20 {
            let inspected = docker
                .inspect_container(&rev_owned.docker_id, None)
                .await
                .map_err(docker_error)?;
            if inspected
                .state
                .as_ref()
                .and_then(|s| s.running)
                .unwrap_or(false)
                && let Ok(_) = exec(
                    docker,
                    &rev_owned.docker_id,
                    vec![
                        "sh".into(),
                        "-c".into(),
                        format!(
                            "wget -q -T 2 -O /dev/null http://127.0.0.1:{}/ || curl -fsS --max-time 2 http://127.0.0.1:{}/ >/dev/null || nc -z 127.0.0.1 {}",
                            spec.port, spec.port, spec.port
                        ),
                    ],
                    vec![],
                    None,
                )
                .await
            {
                return Ok(());
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        Err(ApiError::Conflict)
    }
    .await;

    if probe_res.is_err() {
        remove_container_force(docker, &rev_owned.docker_id).await;
        let mut j = store.journal.lock().await;
        j.resources.remove(&rev_resource_id);
        let _ = store.save(&j).await;
        return Err(ApiError::Conflict);
    }

    Ok((rev_owned, container_name))
}

pub async fn execute(store: &Store, op: &Operation, spec: &GitDeploySpec) -> Result<(), ApiError> {
    spec.validate(op)?;
    let docker = connect()?;
    let secrets = spec.secrets();

    {
        let mut j = store.journal.lock().await;
        if j.websites.iter().any(|(id, record)| {
            id != &op.resource_id
                && !record.deleted
                && record.hostnames.iter().any(|h| spec.hostnames.contains(h))
        }) {
            return Err(ApiError::Conflict);
        }
        if !j.websites.contains_key(&op.resource_id) {
            if spec.command == "rollback" {
                return Err(ApiError::NotFound);
            }
            j.websites.insert(
                op.resource_id.clone(),
                WebsiteRecord {
                    restore_pending: false,
                    recovery_backend: None,
                    deployment: None,
                    managed_database: None,
                    server_id: spec.server_id.clone(),
                    hostnames: spec.hostnames.clone(),
                    tls_hosts: Default::default(),
                    redirects: Default::default(),
                    redirect_destinations: Default::default(),
                    primary_https: false,
                    route_protection: None,
                    backend_target: None,
                    runtime: spec.resolved_runtime(),
                    steps: vec![],
                    desired: "running".into(),
                    wordpress: None,
                    deleted: false,
                    retained_data: false,
                    retained_database: false,
                },
            );
            store.save(&j).await?;
        }
    }

    let (_proxy, network) = ensure_site_network_and_proxy(store, op, spec).await?;

    let mut collected_logs = String::new();
    let (image_tag, image_digest, commit_sha) = if spec.command == "rollback" {
        let img = spec.rollback_image.as_ref().ok_or(ApiError::Validation)?;
        let inspected = docker
            .inspect_image(img)
            .await
            .map_err(|_| ApiError::NotFound)?;
        let digest = inspected
            .repo_digests
            .and_then(|d| d.first().cloned())
            .or(inspected.id)
            .unwrap_or_else(|| img.clone());
        if let Some(expected) = &spec.rollback_digest
            && expected != &digest
            && !digest.contains(expected)
        {
            return Err(ApiError::Conflict);
        }
        collected_logs.push_str(&format!(
            "Rolling back to retained image {img} ({digest})\n"
        ));
        (img.clone(), digest, spec.commit_sha.clone())
    } else {
        let base_root = store
            .path
            .as_deref()
            .and_then(Path::parent)
            .map(Path::to_path_buf)
            .unwrap_or_else(std::env::temp_dir);
        let ws_path = base_root.join("git-builds").join(&op.id);
        std::fs::create_dir_all(&ws_path).map_err(|_| ApiError::Internal)?;
        let _cleanup = BuildWorkspace(ws_path.clone());

        let (repo_root, resolved_sha, clone_logs) =
            match isolated_clone(&docker, spec, &ws_path).await {
                Ok(res) => res,
                Err(e) => {
                    let scrubbed = scrub_secrets(&format!("Git checkout failed: {e:?}"), &secrets);
                    update_receipt_metadata(
                        store,
                        &op.id,
                        DeployReceiptMeta {
                            commit_sha: spec.commit_sha.as_deref(),
                            image_tag: None,
                            image_digest: None,
                            build_status: "Failed",
                            deployment_status: "Failed",
                            log_excerpt: &scrubbed,
                        },
                    )
                    .await;
                    return Err(e);
                }
            };
        collected_logs.push_str(&clone_logs);

        let tag = format!(
            "syscraft-git-{}:{}",
            op.resource_id.replace('-', ""),
            &spec.deployment_id.replace('-', "")[..12]
        );
        let build_res = if spec.build_strategy == "static" {
            isolated_static_build(&docker, spec, &repo_root, &ws_path, &tag).await
        } else {
            let sub_root = if spec.root_directory == "." {
                repo_root.clone()
            } else {
                repo_root.join(&spec.root_directory)
            };
            let canonical_repo =
                std::fs::canonicalize(&repo_root).map_err(|_| ApiError::Validation)?;
            let canonical_sub =
                std::fs::canonicalize(&sub_root).map_err(|_| ApiError::Validation)?;
            let dockerfile_abs = canonical_sub.join(&spec.dockerfile_path);
            let canonical_df =
                std::fs::canonicalize(&dockerfile_abs).map_err(|_| ApiError::Validation)?;
            if !canonical_sub.starts_with(&canonical_repo)
                || !canonical_df.starts_with(&canonical_sub)
                || !canonical_df.is_file()
            {
                return Err(ApiError::Forbidden);
            }
            docker_build_context(
                &docker,
                &canonical_sub,
                &spec.dockerfile_path,
                &tag,
                spec.memory_mib,
            )
            .await
            .map(|(digest, img_logs)| (img_logs, digest, None))
        };
        match build_res {
            Ok((logs, digest, _)) => {
                collected_logs.push_str(&logs);
                (tag, digest, Some(resolved_sha))
            }
            Err(e) => {
                let scrubbed = scrub_secrets(&collected_logs, &secrets);
                update_receipt_metadata(
                    store,
                    &op.id,
                    DeployReceiptMeta {
                        commit_sha: Some(&resolved_sha),
                        image_tag: Some(&tag),
                        image_digest: None,
                        build_status: "Failed",
                        deployment_status: "Failed",
                        log_excerpt: &scrubbed,
                    },
                )
                .await;
                return Err(e);
            }
        }
    };

    let (rev_owned, container_name) = match start_and_verify_revision(
        &docker,
        store,
        op,
        spec,
        &network,
        &image_tag,
        &spec.deployment_id,
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
            collected_logs
                .push_str("\nHealth check failed; previous active revision remains live.\n");
            let scrubbed = scrub_secrets(&collected_logs, &secrets);
            update_receipt_metadata(
                store,
                &op.id,
                DeployReceiptMeta {
                    commit_sha: commit_sha.as_deref(),
                    image_tag: Some(&image_tag),
                    image_digest: Some(&image_digest),
                    build_status: "Succeeded",
                    deployment_status: "Failed",
                    log_excerpt: &scrubbed,
                },
            )
            .await;
            return Err(e);
        }
    };

    // Identify previous active revision and website snapshot BEFORE updating journal pointers.
    let (previous_site, previous_app) = {
        let j = store.journal.lock().await;
        let prev_site = j.websites.get(&op.resource_id).cloned();
        let prev_app = active_app_from_journal(&j, &op.resource_id, &store.identity);
        (prev_site, prev_app)
    };

    {
        let mut j = store.journal.lock().await;
        if let Some(site) = j.websites.get_mut(&op.resource_id) {
            site.backend_target = Some(format!("http://{container_name}:{}", spec.port));
            site.desired = "running".into();
            site.deleted = false;
            site.runtime = spec.resolved_runtime();
            site.deployment = Some(json!({
                "deployment_id": spec.deployment_id,
                "resource_id": rev_owned.resource_id,
                "commit_sha": commit_sha,
                "image_tag": image_tag,
                "image_digest": image_digest,
            }));
        }
        store.save(&j).await?;
    }

    if let Err(err) =
        crate::proxy::apply_website(store, &spec.server_id, &op.resource_id, &spec.hostnames).await
    {
        // Roll back website pointers and discard the unrouted revision container so the previous
        // active revision remains tracked and live.
        {
            let mut j = store.journal.lock().await;
            if let Some(prev) = previous_site {
                j.websites.insert(op.resource_id.clone(), prev);
            }
            j.resources.remove(&rev_owned.resource_id);
            let _ = store.save(&j).await;
        }
        remove_container_force(&docker, &rev_owned.docker_id).await;
        return Err(err);
    }

    if let Some(prev_app) = previous_app
        && prev_app.docker_id != rev_owned.docker_id
    {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        remove_container_force(&docker, &prev_app.docker_id).await;
        let mut j = store.journal.lock().await;
        j.resources.remove(&prev_app.resource_id);
        let _ = store.save(&j).await;
    }

    collected_logs.push_str(&format!(
        "\nDeployment active on {container_name}:{} ({image_tag})\n",
        spec.port
    ));
    let scrubbed = scrub_secrets(&collected_logs, &secrets);
    update_receipt_metadata(
        store,
        &op.id,
        DeployReceiptMeta {
            commit_sha: commit_sha.as_deref(),
            image_tag: Some(&image_tag),
            image_digest: Some(&image_digest),
            build_status: "Succeeded",
            deployment_status: "Succeeded",
            log_excerpt: &scrubbed,
        },
    )
    .await;
    Ok(())
}

fn active_app_resource_id(journal: &Journal, site_id: &str) -> String {
    journal
        .websites
        .get(site_id)
        .and_then(|site| site.deployment.as_ref())
        .and_then(|deployment| deployment.get("resource_id"))
        .and_then(|value| value.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| component(site_id, "app"))
}

fn active_app_from_journal(journal: &Journal, site_id: &str, identity: &str) -> Option<Owned> {
    let primary_id = active_app_resource_id(journal, site_id);
    journal
        .resources
        .get(&primary_id)
        .or_else(|| journal.resources.get(&component(site_id, "app")))
        .filter(|owned| owned.kind == "container" && owned.server_identity == identity)
        .cloned()
}

pub async fn observe(store: &Store, id: &str, site: &WebsiteRecord) -> Result<Value, ApiError> {
    let (app, network_id) = {
        let j = store.journal.lock().await;
        let app = active_app_from_journal(&j, id, &store.identity);
        let network_id = j
            .resources
            .get(&component(id, "network"))
            .map(|r| r.docker_id.clone());
        (app, network_id)
    };
    let mut status = if site.deleted {
        "deleted"
    } else {
        "provisioning"
    };
    let mut healthy = None;
    let mut drift = vec![];
    if !site.deleted
        && let Some(app) = app.as_ref()
    {
        match connect() {
            Ok(docker) => match verify(&docker, app, store).await {
                Ok(actual) => {
                    status = if actual["State"]["Running"] == true {
                        "running"
                    } else {
                        "stopped"
                    };
                    if let Some(state) = actual["State"]["Health"]["Status"]
                        .as_str()
                        .filter(|_| actual["State"]["Running"] == true)
                    {
                        healthy = match state {
                            "healthy" => Some(true),
                            "unhealthy" => Some(false),
                            _ => None,
                        };
                        if state == "unhealthy" {
                            status = "unhealthy";
                        }
                    } else if status == "running" {
                        healthy = Some(true);
                    }
                    if status != site.desired {
                        drift.push("runtime_state");
                    }
                }
                Err(ApiError::NotFound) => {
                    status = "missing";
                    drift.push("runtime_missing");
                }
                Err(error) => return Err(error),
            },
            Err(_) => status = "unavailable",
        }
    }
    Ok(json!({
        "status": status,
        "healthy": healthy,
        "container_id": app.filter(|_| !site.deleted).map(|r| r.docker_id),
        "network_id": network_id,
        "volume_id": null,
        "database_name": "",
        "database_user": "",
        "http_port": crate::proxy::http_port(store, &site.server_id, 8080).await?,
        "runtime": site.runtime,
        "primary_https": site.primary_https,
        "steps": site.steps,
        "wordpress": null,
        "drift": drift,
        "retained_data": site.retained_data,
        "retained_database": false,
        "deployment": site.deployment,
    }))
}

pub async fn lifecycle(store: &Store, op: &Operation, spec: &WebsiteSpec) -> Result<(), ApiError> {
    let docker = connect()?;
    let app = {
        let j = store.journal.lock().await;
        active_app_from_journal(&j, &op.resource_id, &store.identity)
    };
    match spec.command.as_str() {
        "start" => {
            if let Some(app) = &app {
                start(&docker, store, app).await?;
            }
            let mut j = store.journal.lock().await;
            if let Some(site) = j.websites.get_mut(&op.resource_id) {
                site.desired = "running".into();
                store.save(&j).await?;
            }
        }
        "stop" => {
            if let Some(app) = &app {
                match verify(&docker, app, store).await {
                    Ok(actual) if actual["State"]["Running"] == true => {
                        docker
                            .stop_container(
                                &app.docker_id,
                                Some(StopContainerOptions {
                                    t: Some(10),
                                    ..Default::default()
                                }),
                            )
                            .await
                            .map_err(docker_error)?;
                    }
                    Ok(_) | Err(ApiError::NotFound) => {}
                    Err(error) => return Err(error),
                }
            }
            let mut j = store.journal.lock().await;
            if let Some(site) = j.websites.get_mut(&op.resource_id) {
                site.desired = "stopped".into();
                store.save(&j).await?;
            }
        }
        "restart" => {
            if let Some(app) = &app {
                verify(&docker, app, store).await?;
                docker
                    .restart_container(
                        &app.docker_id,
                        Some(RestartContainerOptions {
                            t: Some(10),
                            ..Default::default()
                        }),
                    )
                    .await
                    .map_err(docker_error)?;
            }
            let mut j = store.journal.lock().await;
            if let Some(site) = j.websites.get_mut(&op.resource_id) {
                site.desired = "running".into();
                store.save(&j).await?;
            }
        }
        "delete" => {
            crate::proxy::remove_website(store, &spec.server_id, &op.resource_id).await?;
            if let Some(app) = &app {
                match verify(&docker, app, store).await {
                    Ok(_) => remove_container_force(&docker, &app.docker_id).await,
                    Err(ApiError::NotFound) => {}
                    Err(error) => return Err(error),
                }
            }
            let mut j = store.journal.lock().await;
            if let Some(app) = &app {
                j.resources.remove(&app.resource_id);
            }
            j.resources.remove(&component(&op.resource_id, "app"));
            if let Some(site) = j.websites.get_mut(&op.resource_id) {
                site.deleted = true;
                site.desired = "deleted".into();
                site.backend_target = None;
                store.save(&j).await?;
            }
        }
        _ => return Err(ApiError::Validation),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_spec() -> GitDeploySpec {
        GitDeploySpec {
            server_id: uuid::Uuid::new_v4().to_string(),
            command: "deploy".into(),
            deployment_id: uuid::Uuid::new_v4().to_string(),
            hostnames: vec!["app.example.com".into()],
            repository_url: "https://git.example.org/team/app.git".into(),
            branch: "main".into(),
            tag: None,
            commit_sha: None,
            build_strategy: "dockerfile".into(),
            root_directory: ".".into(),
            build_image: "node:24-bookworm-slim".into(),
            build_command: "npm ci && npm run build".into(),
            output_directory: "dist".into(),
            dockerfile_path: "Dockerfile".into(),
            port: 3000,
            cpu_cores: 1.0,
            memory_mib: 512,
            restart_policy: "unless-stopped".into(),
            env_vars: BTreeMap::from([("NODE_ENV".into(), "production".into())]),
            credential: None,
            rollback_image: None,
            rollback_digest: None,
            runtime: None,
        }
    }

    #[test]
    fn validates_git_urls_and_blocks_ssrf_and_traversal() {
        assert!(validate_git_url("https://github.com/org/repo.git"));
        assert!(validate_git_url("ssh://git@git.example.org/org/repo.git"));
        assert!(validate_git_url("git@codeberg.org:org/repo.git"));

        for bad in [
            "file:///etc/passwd",
            "ext::id",
            "http://example.com/a/b.git",
            "https://user:pass@example.com/a/b.git",
            "https://127.0.0.1/a/b.git",
            "https://169.254.169.254/latest",
            "https://192.168.1.50/a/b.git",
            "https://[::1]/a/b.git",
            "https://localhost/a/b.git",
            "git@127.0.0.1:org/repo.git",
            "--upload-pack=sh https://example.com/a/b.git",
            "https://example.com/a/../b.git",
        ] {
            assert!(!validate_git_url(bad), "expected rejection for {bad}");
        }
    }

    #[test]
    fn validates_deploy_and_rollback_specs_and_scrubs_secrets() {
        let site_id = uuid::Uuid::new_v4().to_string();
        let mut s = sample_spec();
        let op = Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: site_id.clone(),
            project_id: site_id.clone(),
            server_identity: uuid::Uuid::new_v4().to_string(),
            docker_id: None,
            request: Action::GitDeployOperation {
                spec: Box::new(s.clone()),
            },
        };
        assert!(s.validate(&op).is_ok());

        s.root_directory = "../outside".into();
        assert!(s.validate(&op).is_err());

        let mut rb = sample_spec();
        rb.command = "rollback".into();
        rb.rollback_image = Some("nginx:latest".into());
        assert!(rb.validate(&op).is_err());

        rb.rollback_image = Some(format!(
            "syscraft-git-{}:abc123def456",
            site_id.replace('-', "")
        ));
        assert!(rb.validate(&op).is_ok());

        let scrubbed = scrub_secrets(
            "secret=glpat-super-secret\n-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
            &["glpat-super-secret"],
        );
        assert!(!scrubbed.contains("glpat-super-secret"));
        assert!(!scrubbed.contains("\nabc\n"));
        assert!(scrubbed.contains("[REDACTED PRIVATE KEY]"));
    }

    #[test]
    fn safe_tar_unpack_rejects_traversal_and_symlinks() {
        let dir = std::env::temp_dir().join(format!("syscraft-tar-sec-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let bad_tar = dir.join("evil.tar");
        {
            let file = std::fs::File::create(&bad_tar).unwrap();
            let mut builder = tar::Builder::new(file);
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            header.set_mode(0o777);
            builder
                .append_link(&mut header, "escape", "/etc/passwd")
                .unwrap();
            builder.finish().unwrap();
        }
        assert!(unpack_safe_tar(&bad_tar, &dir.join("out"), 1024 * 1024).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn git_deploy_observe_resolves_active_revision_resource_and_deleted_state() {
        let site_id = uuid::Uuid::new_v4().to_string();
        let server_id = uuid::Uuid::new_v4().to_string();
        let rev_resource_id = component(&site_id, "app-rev-1234567890ab");
        let store = Store::new("a".repeat(64), server_id.clone());
        let spec = sample_spec();
        let mut site = WebsiteRecord {
            restore_pending: false,
            recovery_backend: None,
            deployment: Some(json!({
                "deployment_id": spec.deployment_id,
                "resource_id": rev_resource_id,
                "commit_sha": "deadbeef",
                "image_tag": "syscraft-git-test:1234567890ab",
                "image_digest": "sha256:abc",
            })),
            managed_database: None,
            server_id: server_id.clone(),
            hostnames: spec.hostnames.clone(),
            tls_hosts: Default::default(),
            redirects: Default::default(),
            redirect_destinations: Default::default(),
            primary_https: false,
            route_protection: None,
            backend_target: Some("http://syscraft-git-test:3000".into()),
            runtime: spec.resolved_runtime(),
            steps: vec![],
            desired: "running".into(),
            wordpress: None,
            deleted: false,
            retained_data: false,
            retained_database: false,
        };
        {
            let mut j = store.journal.lock().await;
            j.resources.insert(
                rev_resource_id.clone(),
                Owned {
                    resource_id: rev_resource_id.clone(),
                    project_id: site_id.clone(),
                    server_identity: store.identity.clone(),
                    kind: "container".into(),
                    docker_id: "docker-rev-123".into(),
                    digest: None,
                },
            );
            j.websites.insert(site_id.clone(), site.clone());
            assert_eq!(active_app_resource_id(&j, &site_id), rev_resource_id);
            let resolved = active_app_from_journal(&j, &site_id, &store.identity).unwrap();
            assert_eq!(resolved.resource_id, rev_resource_id);
            assert_eq!(resolved.docker_id, "docker-rev-123");
        }

        // With deleted=true, observe reports deleted and hides container_id.
        site.deleted = true;
        let observed = observe(&store, &site_id, &site).await.unwrap();
        assert_eq!(observed["status"], "deleted");
        assert!(observed["container_id"].is_null());
    }
}
