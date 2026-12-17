//! Agent-initiated outbound enrollment, heartbeat, capability reporting, credential rotation,
//! and mutually authenticated reverse-tunnel RPC dispatch.
use axum::{
    Router,
    body::Body,
    http::{HeaderName, HeaderValue, Method, Request},
};
use hmac::{Hmac, Mac};
use http_body_util::{BodyExt, Limited};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{
    collections::BTreeMap,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::RwLock;
use tower::ServiceExt;
use url::Url;
use zeroize::Zeroize;

pub const PROTOCOL_VERSION: &str = "v1";
const MAX_TUNNEL_REPLY_BYTES: usize = 2 * 1024 * 1024;
const MAX_BACKOFF_SECONDS: u64 = 30;

#[derive(Clone, Debug)]
pub struct RemoteConfig {
    pub control_plane_url: Url,
    pub enrollment_token: Option<String>,
    pub credentials_path: PathBuf,
    pub re_enroll: bool,
    pub ca_cert_path: Option<PathBuf>,
    pub client_identity_path: Option<PathBuf>,
}

impl RemoteConfig {
    pub fn from_env(state_path: &Path) -> Result<Option<Self>, String> {
        let Ok(raw_url) = std::env::var("SYSCRAFT_CONTROL_PLANE_URL") else {
            return Ok(None);
        };
        let url = Url::parse(raw_url.trim())
            .map_err(|_| "SYSCRAFT_CONTROL_PLANE_URL must be a valid URL".to_string())?;
        let is_loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
        if url.scheme() != "https" && !(url.scheme() == "http" && is_loopback) {
            return Err(
                "SYSCRAFT_CONTROL_PLANE_URL must use https (http allowed on loopback only)".into(),
            );
        }
        if !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
            return Err(
                "SYSCRAFT_CONTROL_PLANE_URL must not contain credentials or queries".into(),
            );
        }
        let parent = state_path
            .parent()
            .unwrap_or_else(|| Path::new("/var/lib/syscraft/agent"));
        let credentials_path = std::env::var("SYSCRAFT_AGENT_CREDENTIALS")
            .map(PathBuf::from)
            .unwrap_or_else(|_| parent.join("remote-credentials.json"));
        let enrollment_token = std::env::var("SYSCRAFT_ENROLLMENT_TOKEN")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let re_enroll = std::env::var("SYSCRAFT_REENROLL").as_deref() == Ok("1");
        let ca_cert_path = std::env::var("SYSCRAFT_CONTROL_PLANE_CA")
            .ok()
            .map(PathBuf::from);
        let client_identity_path = std::env::var("SYSCRAFT_CONTROL_PLANE_CLIENT_PEM")
            .ok()
            .map(PathBuf::from);
        Ok(Some(Self {
            control_plane_url: url,
            enrollment_token,
            credentials_path,
            re_enroll,
            ca_cert_path,
            client_identity_path,
        }))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PersistedCredentials {
    pub control_plane_url: String,
    pub server_id: String,
    pub identity: String,
    pub token: String,
    pub expires_at: String,
}

impl Drop for PersistedCredentials {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}

impl PersistedCredentials {
    pub fn load(path: &Path) -> Result<Option<Self>, String> {
        if !path.exists() {
            return Ok(None);
        }
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("failed reading remote credentials: {e}"))?;
        let creds: Self = serde_json::from_str(&content)
            .map_err(|_| "invalid remote credentials file".to_string())?;
        Ok(Some(creds))
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        use std::io::Write;
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

        let parent = path
            .parent()
            .ok_or_else(|| "credentials path requires a parent directory".to_string())?;
        if parent.exists() {
            if std::fs::symlink_metadata(parent)
                .map_err(|e| format!("failed inspecting credentials directory: {e}"))?
                .file_type()
                .is_symlink()
            {
                return Err("refusing symlinked credentials directory".into());
            }
        } else {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|e| format!("failed creating credentials directory: {e}"))?;
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| format!("failed securing credentials directory: {e}"))?;
        }
        let tmp = path.with_extension("json.tmp");
        let _ = std::fs::remove_file(&tmp);
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| "failed serializing credentials".to_string())?;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&tmp)
            .map_err(|e| format!("failed creating credentials temp file: {e}"))?;
        file.write_all(&bytes)
            .map_err(|e| format!("failed writing credentials: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("failed syncing credentials: {e}"))?;
        std::fs::rename(&tmp, path).map_err(|e| format!("failed committing credentials: {e}"))?;
        if let Ok(dir) = std::fs::File::open(parent) {
            let _ = dir.sync_all();
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCapabilities {
    pub protocol_version: String,
    pub agent_version: String,
    pub docker: bool,
    pub hosting: bool,
    pub proxy: bool,
    pub databases: bool,
    pub backups: bool,
    pub security: bool,
    pub updates: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub architecture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollResponse {
    pub server_id: String,
    pub identity: String,
    pub token: String,
    pub expires_at: String,
    pub protocol_version: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotatedCredential {
    pub token: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatResponse {
    pub ok: bool,
    pub server_protocol_version: String,
    pub rotated_credential: Option<RotatedCredential>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelRequestEnvelope {
    pub call_id: String,
    pub method: String,
    pub path: String,
    pub headers: BTreeMap<String, String>,
    pub body: Option<String>,
    pub issued_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelReplyEnvelope {
    pub call_id: String,
    pub status: u16,
    pub body: String,
}

/// Computes the exact HMAC-SHA256 signature expected by the control plane's `verifyTunnelSignature`.
pub fn sign_request(
    token: &str,
    identity: &str,
    method: &str,
    path: &str,
    timestamp: &str,
    body: &str,
) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(token.as_bytes()).expect("HMAC accepts any key length");
    mac.update(
        format!(
            "{}\n{}\n{}\n{}\n{}",
            method.to_uppercase(),
            path,
            timestamp,
            identity,
            body
        )
        .as_bytes(),
    );
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Bounded exponential backoff: 1s, 2s, 4s, 8s, 16s, capped at 30s.
pub fn backoff_delay(attempt: u32) -> Duration {
    let exp = 1_u64
        .checked_shl(attempt.min(5))
        .unwrap_or(MAX_BACKOFF_SECONDS);
    Duration::from_secs(exp.min(MAX_BACKOFF_SECONDS))
}

pub fn generate_cryptographic_identity() -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("syscraft-agent-{}", &raw[..24])
}

pub fn build_http_client(config: &RemoteConfig) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30));
    if let Some(ca_path) = &config.ca_cert_path {
        let pem = std::fs::read(ca_path).map_err(|e| format!("failed reading CA file: {e}"))?;
        let cert = reqwest::Certificate::from_pem(&pem)
            .map_err(|e| format!("invalid CA certificate: {e}"))?;
        builder = builder.add_root_certificate(cert);
    }
    if let Some(identity_path) = &config.client_identity_path {
        let pem = std::fs::read(identity_path)
            .map_err(|e| format!("failed reading client identity PEM: {e}"))?;
        let identity = reqwest::Identity::from_pem(&pem)
            .map_err(|e| format!("invalid client identity PEM: {e}"))?;
        builder = builder.identity(identity);
    }
    builder
        .build()
        .map_err(|e| format!("failed building outbound HTTP client: {e}"))
}

pub fn collect_capabilities(docker_available: bool) -> AgentCapabilities {
    AgentCapabilities {
        protocol_version: PROTOCOL_VERSION.into(),
        agent_version: env!("CARGO_PKG_VERSION").into(),
        docker: docker_available,
        hosting: true,
        proxy: true,
        databases: true,
        backups: true,
        security: true,
        updates: true,
        architecture: Some(std::env::consts::ARCH.into()),
        os: Some(std::env::consts::OS.into()),
    }
}

pub async fn enroll(
    client: &reqwest::Client,
    base_url: &Url,
    enrollment_token: &str,
    identity: &str,
    hostname: &str,
    capabilities: AgentCapabilities,
) -> Result<PersistedCredentials, String> {
    let endpoint = base_url
        .join("/api/agent/enroll")
        .map_err(|_| "invalid enrollment URL".to_string())?;
    let payload = serde_json::json!({
        "token": enrollment_token,
        "identity": identity,
        "hostname": hostname,
        "capabilities": capabilities,
    });
    let response = client
        .post(endpoint)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("enrollment request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "enrollment rejected with status {}",
            response.status()
        ));
    }
    let body: EnrollResponse = response
        .json()
        .await
        .map_err(|_| "invalid enrollment response payload".to_string())?;
    if body.protocol_version != PROTOCOL_VERSION {
        return Err(format!(
            "incompatible control-plane protocol version: {}",
            body.protocol_version
        ));
    }
    Ok(PersistedCredentials {
        control_plane_url: base_url.to_string(),
        server_id: body.server_id,
        identity: body.identity,
        token: body.token,
        expires_at: body.expires_at,
    })
}

fn unix_timestamp_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub async fn send_heartbeat(
    client: &reqwest::Client,
    base_url: &Url,
    creds: &PersistedCredentials,
    monitor: &crate::monitor::Monitor,
) -> Result<HeartbeatResponse, String> {
    let (docker_available, running_containers) = match crate::docker::list().await {
        Ok(val) => {
            let running = val["containers"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter(|c| c["state"].as_str() == Some("running"))
                        .count()
                })
                .unwrap_or(0);
            (true, Some(running))
        }
        Err(_) => (false, None),
    };
    let info = monitor.read("info");
    let metrics = monitor.read("metrics");
    let disks = monitor.read("disks");
    let root_disk = disks.as_ref().and_then(|v| {
        v.as_array().and_then(|arr| {
            arr.iter()
                .find(|d| d["mount_point"].as_str() == Some("/"))
                .or_else(|| arr.first())
        })
    });
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    let body = serde_json::json!({
        "identity": creds.identity,
        "timestamp": now_ms,
        "capabilities": collect_capabilities(docker_available),
        "dockerAvailable": docker_available,
        "cpuCores": info.as_ref().and_then(|v| v["logical_cpus"].as_u64()),
        "cpuPercent": metrics.as_ref().and_then(|v| v["cpu_percent"].as_f64()),
        "memoryPercent": metrics.as_ref().and_then(|v| v["memory_percent"].as_f64()),
        "diskPercent": metrics.as_ref().and_then(|v| v["disk_percent"].as_f64()),
        "memoryTotalBytes": info.as_ref().and_then(|v| v["total_memory_bytes"].as_u64()),
        "memoryAvailableBytes": info.as_ref().and_then(|v| v["available_memory_bytes"].as_u64()),
        "diskTotalBytes": root_disk.and_then(|d| d["total_bytes"].as_u64()),
        "diskAvailableBytes": root_disk.and_then(|d| d["available_bytes"].as_u64()),
        "runningContainers": running_containers,
    });
    let body_text = serde_json::to_string(&body).map_err(|_| "serialize heartbeat failed")?;
    let path = "/api/agent/heartbeat";
    let timestamp = unix_timestamp_secs().to_string();
    let signature = sign_request(
        &creds.token,
        &creds.identity,
        "POST",
        path,
        &timestamp,
        &body_text,
    );
    let endpoint = base_url
        .join(path)
        .map_err(|_| "invalid heartbeat URL".to_string())?;
    let response = client
        .post(endpoint)
        .header("authorization", format!("Bearer {}", creds.token))
        .header("x-syscraft-agent-id", &creds.identity)
        .header("x-syscraft-timestamp", &timestamp)
        .header("x-syscraft-signature", &signature)
        .header("content-type", "application/json")
        .body(body_text)
        .send()
        .await
        .map_err(|e| format!("heartbeat request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "heartbeat rejected with status {}",
            response.status()
        ));
    }
    response
        .json::<HeartbeatResponse>()
        .await
        .map_err(|_| "invalid heartbeat response".to_string())
}

/// Dispatches an authenticated control-plane tunnel envelope directly against the agent's Axum router.
pub async fn dispatch_local_request(
    router: Router,
    envelope: TunnelRequestEnvelope,
) -> TunnelReplyEnvelope {
    let now = unix_timestamp_secs();
    if !matches!(envelope.method.as_str(), "GET" | "POST")
        || !envelope.path.starts_with("/api/v1/")
        || now.abs_diff(envelope.issued_at) > 60
    {
        return TunnelReplyEnvelope {
            call_id: envelope.call_id,
            status: 400,
            body: r#"{"error":{"code":"validation_error","message":"invalid tunnel request"}}"#
                .into(),
        };
    }

    let method = match envelope.method.as_str() {
        "POST" => Method::POST,
        _ => Method::GET,
    };
    let mut builder = Request::builder().method(method).uri(&envelope.path);
    for (k, v) in &envelope.headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(name, val);
        }
    }
    let body = envelope.body.unwrap_or_default();
    let req = match builder.body(Body::from(body)) {
        Ok(req) => req,
        Err(_) => {
            return TunnelReplyEnvelope {
                call_id: envelope.call_id,
                status: 400,
                body: r#"{"error":{"code":"validation_error","message":"malformed request"}}"#
                    .into(),
            };
        }
    };

    match router.oneshot(req).await {
        Ok(response) => {
            let status = response.status().as_u16();
            match Limited::new(response.into_body(), MAX_TUNNEL_REPLY_BYTES)
                .collect()
                .await
            {
                Ok(collected) => {
                    let bytes = collected.to_bytes();
                    TunnelReplyEnvelope {
                        call_id: envelope.call_id,
                        status,
                        body: String::from_utf8_lossy(&bytes).into_owned(),
                    }
                }
                Err(_) => TunnelReplyEnvelope {
                    call_id: envelope.call_id,
                    status: 502,
                    body: r#"{"error":{"code":"internal_error","message":"failed reading or oversized response body"}}"#
                        .into(),
                },
            }
        }
        Err(_) => TunnelReplyEnvelope {
            call_id: envelope.call_id,
            status: 500,
            body: r#"{"error":{"code":"internal_error","message":"router dispatch failed"}}"#
                .into(),
        },
    }
}

pub async fn run_outbound_loop(
    config: RemoteConfig,
    store: crate::operations::Store,
    monitor: crate::monitor::Monitor,
    mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
) {
    let client = match build_http_client(&config) {
        Ok(c) => c,
        Err(err) => {
            tracing::error!(error = %err, "cannot initialize outbound agent HTTP client");
            return;
        }
    };

    let existing = match PersistedCredentials::load(&config.credentials_path) {
        Ok(creds) => creds,
        Err(err) => {
            tracing::warn!(
                error = %err,
                path = %config.credentials_path.display(),
                "failed loading persisted remote credentials"
            );
            None
        }
    };
    let initial_creds = if let Some(creds) = existing.filter(|_| !config.re_enroll) {
        creds
    } else if let Some(enroll_token) = &config.enrollment_token {
        let identity = std::env::var("SYSCRAFT_AGENT_ID")
            .ok()
            .filter(|v| !v.is_empty() && v != "syscraft-local")
            .unwrap_or_else(generate_cryptographic_identity);
        let hostname = sysinfo::System::host_name().unwrap_or_else(|| "syscraft-node".into());
        let docker_ok = crate::docker::connect().is_ok();
        let mut attempt = 0_u32;
        loop {
            match enroll(
                &client,
                &config.control_plane_url,
                enroll_token,
                &identity,
                &hostname,
                collect_capabilities(docker_ok),
            )
            .await
            {
                Ok(creds) => {
                    if let Err(err) = creds.save(&config.credentials_path) {
                        tracing::error!(error = %err, "failed saving enrolled credentials");
                        return;
                    }
                    tracing::info!(
                        server_id = %creds.server_id,
                        identity = %creds.identity,
                        "enrolled remote agent with control plane"
                    );
                    break creds;
                }
                Err(err) => {
                    let delay = backoff_delay(attempt);
                    attempt = attempt.saturating_add(1);
                    tracing::warn!(error = %err, retry_secs = delay.as_secs(), "agent enrollment failed; retrying");
                    tokio::select! {
                        _ = tokio::time::sleep(delay) => {}
                        _ = shutdown_rx.changed() => return,
                    }
                }
            }
        }
    } else {
        tracing::error!(
            "SYSCRAFT_CONTROL_PLANE_URL set without existing credentials or SYSCRAFT_ENROLLMENT_TOKEN"
        );
        return;
    };

    let creds = Arc::new(RwLock::new(initial_creds.clone()));
    let make_router = |c: &PersistedCredentials| {
        let scoped = store.with_credentials(c.token.clone(), c.identity.clone(), None);
        crate::routes::router_with_store_and_monitor(
            c.token.clone(),
            c.identity.clone(),
            scoped,
            monitor.clone(),
        )
    };
    let router = Arc::new(RwLock::new(make_router(&initial_creds)));

    let hb_client = client.clone();
    let hb_url = config.control_plane_url.clone();
    let hb_creds = creds.clone();
    let hb_router = router.clone();
    let hb_creds_path = config.credentials_path.clone();
    let hb_store = store.clone();
    let hb_monitor = monitor.clone();
    let mut hb_shutdown = shutdown_rx.clone();
    let hb_interval_secs = std::env::var("SYSCRAFT_HEARTBEAT_INTERVAL_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .map(|v| v.clamp(1, 300))
        .unwrap_or(30);
    let hb_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(hb_interval_secs));
        loop {
            tokio::select! {
                _ = interval.tick() => {}
                _ = hb_shutdown.changed() => break,
            }
            let snapshot = hb_creds.read().await.clone();
            match send_heartbeat(&hb_client, &hb_url, &snapshot, &hb_monitor).await {
                Ok(resp) => {
                    if resp.server_protocol_version != PROTOCOL_VERSION {
                        tracing::warn!(
                            server_protocol = %resp.server_protocol_version,
                            agent_protocol = PROTOCOL_VERSION,
                            "control plane protocol version mismatch"
                        );
                    }
                    if let Some(rotated) = resp.rotated_credential {
                        let mut updated = snapshot.clone();
                        updated.token = rotated.token;
                        if let Some(exp) = rotated.expires_at {
                            updated.expires_at = exp;
                        }
                        match updated.save(&hb_creds_path) {
                            Ok(()) => {
                                let scoped = hb_store.with_credentials(
                                    updated.token.clone(),
                                    updated.identity.clone(),
                                    None,
                                );
                                *hb_creds.write().await = updated.clone();
                                *hb_router.write().await =
                                    crate::routes::router_with_store_and_monitor(
                                        updated.token.clone(),
                                        updated.identity.clone(),
                                        scoped,
                                        hb_monitor.clone(),
                                    );
                                tracing::info!("applied rotated agent credential");
                            }
                            Err(err) => {
                                tracing::error!(error = %err, "failed persisting rotated agent credential");
                            }
                        }
                    }
                }
                Err(err) => {
                    tracing::warn!(component = "syscraft-agent", server_id = %snapshot.server_id, error = %err, "outbound heartbeat failed");
                }
            }
        }
    });

    let mut attempt = 0_u32;
    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        let snapshot = creds.read().await.clone();
        let path = "/api/agent/tunnel";
        let timestamp = unix_timestamp_secs().to_string();
        let signature = sign_request(
            &snapshot.token,
            &snapshot.identity,
            "GET",
            path,
            &timestamp,
            "",
        );
        let endpoint = match config.control_plane_url.join(path) {
            Ok(url) => url,
            Err(_) => break,
        };
        let poll_result = tokio::select! {
            res = client
                .get(endpoint.clone())
                .header("authorization", format!("Bearer {}", snapshot.token))
                .header("x-syscraft-agent-id", &snapshot.identity)
                .header("x-syscraft-timestamp", &timestamp)
                .header("x-syscraft-signature", &signature)
                .send() => res,
            _ = shutdown_rx.changed() => break,
        };
        match poll_result {
            Ok(resp) if resp.status().as_u16() == 204 => {
                attempt = 0;
            }
            Ok(resp) if resp.status().is_success() => {
                attempt = 0;
                match resp.json::<TunnelRequestEnvelope>().await {
                    Ok(envelope) => {
                        let call_id = envelope.call_id.clone();
                        let active_router = router.read().await.clone();
                        let reply = dispatch_local_request(active_router, envelope).await;
                        match serde_json::to_string(&reply) {
                            Ok(reply_text) => {
                                let reply_creds = creds.read().await.clone();
                                let reply_ts = unix_timestamp_secs().to_string();
                                let reply_sig = sign_request(
                                    &reply_creds.token,
                                    &reply_creds.identity,
                                    "POST",
                                    path,
                                    &reply_ts,
                                    &reply_text,
                                );
                                match client
                                    .post(endpoint)
                                    .header(
                                        "authorization",
                                        format!("Bearer {}", reply_creds.token),
                                    )
                                    .header("x-syscraft-agent-id", &reply_creds.identity)
                                    .header("x-syscraft-timestamp", &reply_ts)
                                    .header("x-syscraft-signature", &reply_sig)
                                    .header("content-type", "application/json")
                                    .body(reply_text)
                                    .send()
                                    .await
                                {
                                    Ok(r) if r.status().is_success() => {}
                                    Ok(r) => {
                                        tracing::warn!(call_id = %call_id, status = r.status().as_u16(), "tunnel reply rejected by control plane");
                                    }
                                    Err(err) => {
                                        tracing::warn!(call_id = %call_id, error = %err, "failed delivering tunnel reply");
                                    }
                                }
                            }
                            Err(err) => {
                                tracing::warn!(call_id = %call_id, error = %err, "failed serializing tunnel reply");
                            }
                        }
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "received malformed tunnel request envelope");
                    }
                }
            }
            Ok(resp) => {
                let delay = backoff_delay(attempt);
                attempt = attempt.saturating_add(1);
                tracing::warn!(
                    component = "syscraft-agent",
                    server_id = %snapshot.server_id,
                    status = resp.status().as_u16(),
                    retry_secs = delay.as_secs(),
                    "outbound tunnel poll rejected; backing off"
                );
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = shutdown_rx.changed() => break,
                }
            }
            Err(err) => {
                let delay = backoff_delay(attempt);
                attempt = attempt.saturating_add(1);
                tracing::warn!(
                    component = "syscraft-agent",
                    server_id = %snapshot.server_id,
                    error = %err,
                    retry_secs = delay.as_secs(),
                    "outbound tunnel poll failed; backing off"
                );
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = shutdown_rx.changed() => break,
                }
            }
        }
    }
    hb_handle.abort();
    let _ = hb_handle.await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_is_exponential_and_bounded() {
        assert_eq!(backoff_delay(0), Duration::from_secs(1));
        assert_eq!(backoff_delay(1), Duration::from_secs(2));
        assert_eq!(backoff_delay(2), Duration::from_secs(4));
        assert_eq!(backoff_delay(3), Duration::from_secs(8));
        assert_eq!(backoff_delay(4), Duration::from_secs(16));
        assert_eq!(backoff_delay(5), Duration::from_secs(30));
        assert_eq!(backoff_delay(99), Duration::from_secs(30));
    }

    #[test]
    fn persists_credentials_with_private_mode_0600() {
        let dir =
            std::env::temp_dir().join(format!("syscraft-remote-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("creds.json");
        let creds = PersistedCredentials {
            control_plane_url: "https://control.internal".into(),
            server_id: uuid::Uuid::new_v4().to_string(),
            identity: "syscraft-agent-fixture01".into(),
            token: "a".repeat(64),
            expires_at: "2027-01-01T00:00:00Z".into(),
        };
        creds.save(&path).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let loaded = PersistedCredentials::load(&path).unwrap().unwrap();
        assert_eq!(loaded.identity, creds.identity);
        assert_eq!(loaded.token, creds.token);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn dispatches_authenticated_tunnel_status_and_rejects_invalid_paths() {
        let token = "b".repeat(64);
        let identity = "syscraft-remote-unit".to_string();
        let router = crate::routes::router_with_identity(token.clone(), identity.clone());
        let mut headers = BTreeMap::new();
        headers.insert("authorization".into(), format!("Bearer {token}"));
        let reply = dispatch_local_request(
            router.clone(),
            TunnelRequestEnvelope {
                call_id: uuid::Uuid::new_v4().to_string(),
                method: "GET".into(),
                path: "/api/v1/status".into(),
                headers,
                body: None,
                issued_at: unix_timestamp_secs(),
            },
        )
        .await;
        assert_eq!(reply.status, 200);
        assert!(reply.body.contains("syscraft-remote-unit"));

        let rejected = dispatch_local_request(
            router,
            TunnelRequestEnvelope {
                call_id: uuid::Uuid::new_v4().to_string(),
                method: "DELETE".into(),
                path: "/api/v1/status".into(),
                headers: BTreeMap::new(),
                body: None,
                issued_at: unix_timestamp_secs(),
            },
        )
        .await;
        assert_eq!(rejected.status, 400);
    }

    #[tokio::test]
    async fn enrolls_heartbeats_and_rotates_credential_against_loopback_control_plane() {
        use axum::{Json, extract::State, routing::post};
        let state = Arc::new(tokio::sync::Mutex::new((
            "c".repeat(64),
            "d".repeat(64),
            false,
        )));
        let app = Router::new()
            .route(
                "/api/agent/enroll",
                post(|Json(body): Json<serde_json::Value>| async move {
                    Json(serde_json::json!({
                        "serverId": uuid::Uuid::new_v4().to_string(),
                        "identity": body["identity"],
                        "token": "c".repeat(64),
                        "expiresAt": "2027-01-01T00:00:00Z",
                        "protocolVersion": "v1",
                    }))
                }),
            )
            .route(
                "/api/agent/heartbeat",
                post(
                    |State(s): State<Arc<tokio::sync::Mutex<(String, String, bool)>>>,
                     headers: axum::http::HeaderMap,
                     body: String| async move {
                        let mut guard = s.lock().await;
                        let identity = headers["x-syscraft-agent-id"].to_str().unwrap();
                        let ts = headers["x-syscraft-timestamp"].to_str().unwrap();
                        let sig = headers["x-syscraft-signature"].to_str().unwrap();
                        let expected = sign_request(
                            &guard.0,
                            identity,
                            "POST",
                            "/api/agent/heartbeat",
                            ts,
                            &body,
                        );
                        assert_eq!(sig, expected);
                        guard.2 = true;
                        Json(serde_json::json!({
                            "ok": true,
                            "serverProtocolVersion": "v1",
                            "rotatedCredential": {
                                "token": guard.1.clone(),
                                "expiresAt": "2027-06-01T00:00:00Z",
                            }
                        }))
                    },
                ),
            )
            .with_state(state.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = Url::parse(&format!("http://{addr}")).unwrap();
        let client = reqwest::Client::new();
        let creds = enroll(
            &client,
            &base,
            &"1".repeat(64),
            "syscraft-agent-loopback1",
            "loopback.internal",
            collect_capabilities(false),
        )
        .await
        .unwrap();
        assert_eq!(creds.token, "c".repeat(64));

        let monitor = crate::monitor::Monitor::default();
        let hb = send_heartbeat(&client, &base, &creds, &monitor)
            .await
            .unwrap();
        assert!(hb.ok);
        assert_eq!(hb.rotated_credential.unwrap().token, "d".repeat(64));
        assert!(state.lock().await.2);
        handle.abort();
    }

    #[tokio::test]
    async fn rejects_oversized_tunnel_response_and_shares_store_lock() {
        use axum::routing::get;
        let dir =
            std::env::temp_dir().join(format!("syscraft-tunnel-cap-{}", uuid::Uuid::new_v4()));
        let state = dir.join("operations.json");
        let base_store = crate::operations::Store::open("e".repeat(64), "id-base".into(), state)
            .await
            .unwrap();
        let tunnel_store = base_store.with_credentials("f".repeat(64), "id-tunnel".into(), None);
        assert!(tunnel_store.path.is_some());
        {
            let guard = tunnel_store.journal.lock().await;
            tunnel_store.save(&guard).await.unwrap();
        }

        let big_body = "x".repeat(MAX_TUNNEL_REPLY_BYTES + 128);
        let router = Router::new().route(
            "/api/v1/status",
            get(move || {
                let body = big_body.clone();
                async move { body }
            }),
        );
        let reply = dispatch_local_request(
            router,
            TunnelRequestEnvelope {
                call_id: uuid::Uuid::new_v4().to_string(),
                method: "GET".into(),
                path: "/api/v1/status".into(),
                headers: BTreeMap::new(),
                body: None,
                issued_at: unix_timestamp_secs(),
            },
        )
        .await;
        assert_eq!(reply.status, 502);
        assert!(reply.body.contains("oversized"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
