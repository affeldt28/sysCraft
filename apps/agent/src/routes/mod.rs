pub mod health;

use crate::error::ApiError;
use axum::{
    Json, Router,
    extract::Request,
    extract::State,
    http::{HeaderMap, header},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub monitor: crate::monitor::Monitor,
    pub identity: String,
    pub operations: crate::operations::Store,
}
pub fn router(token: String) -> Router {
    router_with_identity(token, "syscraft-local".into())
}
pub fn router_with_identity(token: String, identity: String) -> Router {
    router_with_store(
        token.clone(),
        identity.clone(),
        crate::operations::Store::new(token, identity),
    )
}
pub fn router_with_store(
    token: String,
    identity: String,
    operations: crate::operations::Store,
) -> Router {
    router_with_store_and_monitor(
        token,
        identity,
        operations,
        crate::monitor::Monitor::start(),
    )
}
pub fn router_with_store_and_monitor(
    token: String,
    identity: String,
    operations: crate::operations::Store,
    monitor: crate::monitor::Monitor,
) -> Router {
    let authentication = crate::auth::TokenAuthentication {
        current: Arc::new(token),
        previous: operations.previous_token.clone(),
    };
    let state = AppState {
        monitor,
        identity,
        operations: operations.clone(),
    };
    let readiness = state.monitor.clone();
    let readiness_store = operations;
    let protected = Router::new()
        .route("/api/v1/status", get(status))
        .route(
            "/api/v1/security",
            get(|| async { Json(crate::security::observe().await) }),
        )
        .route(
            "/api/v1/databases/catalog",
            axum::routing::post(database_catalog),
        )
        .route(
            "/api/v1/databases/probe",
            axum::routing::post(database_probe),
        )
        .route(
            "/api/v1/security/hardening",
            get(|| async {
                tokio::time::timeout(
                    std::time::Duration::from_secs(15),
                    crate::security::hardening::observe(),
                )
                .await
                .map_err(|_| ApiError::Timeout)?
                .map(Json)
            }),
        )
        .route("/api/v1/security/{id}", get(security_managed))
        .route("/api/v1/proxy/{id}", get(proxy))
        .route("/api/v1/websites/{id}", get(website))
        .route(
            "/api/v1/websites/{id}/files",
            get(website_files_read).post(website_files_mutate),
        )
        .route("/api/v1/websites", get(websites))
        .route("/api/v1/docker/operations", axum::routing::post(submit))
        .route(
            "/api/v1/system/packages",
            get(|| async { crate::host_packages::inventory().await.map(Json) })
                .post(host_package_job),
        )
        .route(
            "/api/v1/system/package-jobs/{id}",
            get(
                |axum::extract::Path(id): axum::extract::Path<uuid::Uuid>| async move {
                    crate::host_packages::status(id)
                        .await
                        .map(|status| Json(serde_json::json!({ "status": status })))
                },
            ),
        )
        .route("/api/v1/system/info", get(info))
        .route("/api/v1/system/metrics", get(metrics))
        .route("/api/v1/metrics/prometheus", get(metrics_prometheus))
        .route("/api/v1/agent/update", axum::routing::post(agent_update))
        .route("/api/v1/agent/updates", get(agent_updates))
        .route("/api/v1/system/disks", get(disks))
        .route("/api/v1/system/services", get(services))
        .route("/api/v1/docker/containers", get(containers))
        .route("/api/v1/docker/images", get(images))
        .route("/api/v1/docker/volumes", get(volumes))
        .route("/api/v1/docker/networks", get(networks))
        .route("/api/v1/docker/containers/{id}", get(details))
        .route("/api/v1/docker/containers/{id}/stats", get(stats))
        .route("/api/v1/docker/containers/{id}/logs", get(logs))
        .route("/api/v1/docker/containers/{id}/logs/follow", get(follow))
        .with_state(state)
        .route_layer(middleware::from_fn_with_state(authentication, authenticate));
    Router::new()
        .route("/health", get(health::health))
        .route(
            "/ready",
            get(move || {
                let monitor = readiness.clone();
                let store = readiness_store.clone();
                async move {
                    let monitor_ready = monitor.read("info").is_some();
                    let journal_ops = store.journal.lock().await.operations.len();
                    let docker_status = if crate::docker::connect().is_ok() {
                        "healthy"
                    } else {
                        "degraded"
                    };
                    (
                        if monitor_ready {
                            axum::http::StatusCode::OK
                        } else {
                            axum::http::StatusCode::SERVICE_UNAVAILABLE
                        },
                        Json(serde_json::json!({
                            "status": if monitor_ready { "ready" } else { "sampling" },
                            "version": env!("CARGO_PKG_VERSION"),
                            "checks": {
                                "monitor": if monitor_ready { "ok" } else { "sampling" },
                                "journal": "ok",
                                "journal_operations": journal_ops,
                            },
                            "dependencies": {
                                "docker": docker_status,
                            }
                        })),
                    )
                }
            }),
        )
        .merge(protected)
        .fallback(|| async { ApiError::NotFound })
        .method_not_allowed_fallback(|| async { ApiError::MethodNotAllowed })
        .layer(middleware::from_fn(observe))
}

async fn authenticate(
    State(token): State<crate::auth::TokenAuthentication>,
    headers: HeaderMap,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)?;
    if !token.accepts(supplied) {
        return Err(ApiError::Unauthorized);
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    Ok(response)
}

async fn status(State(state): State<AppState>) -> Json<syscraft_core::AgentStatus> {
    Json(syscraft_core::AgentStatus {
        api_version: "v1",
        status: "healthy",
        service: "syscraft-agent",
        version: env!("CARGO_PKG_VERSION"),
        identity: state.identity,
    })
}
async fn info(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    state
        .monitor
        .read("info")
        .map(Json)
        .ok_or(ApiError::AgentUnavailable)
}
async fn metrics(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    state
        .monitor
        .read("metrics")
        .map(Json)
        .ok_or(ApiError::AgentUnavailable)
}
async fn disks(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    state
        .monitor
        .read("disks")
        .map(Json)
        .ok_or(ApiError::AgentUnavailable)
}
async fn services() -> Json<serde_json::Value> {
    Json(crate::services::list().await)
}
async fn containers() -> Result<Json<serde_json::Value>, ApiError> {
    crate::docker::list().await.map(Json)
}
async fn details(
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    crate::docker::details(&id).await.map(Json)
}
async fn stats(
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    crate::docker::stats(&id).await.map(Json)
}
async fn logs(
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
) -> Result<Json<serde_json::Value>, ApiError> {
    let tail = match query {
        None => 100,
        Some(value) => value
            .strip_prefix("tail=")
            .and_then(|value| value.parse::<u16>().ok())
            .ok_or(ApiError::Validation)?,
    };
    crate::docker::logs(&id, tail).await.map(Json)
}
async fn observe(request: Request, next: Next) -> Response {
    let id = request
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| {
            value.len() <= 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
        .map(String::from)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let start = std::time::Instant::now();
    let path = request.uri().path().to_string();
    let operation = path.split('/').take(5).collect::<Vec<_>>().join("/");
    let is_sse = path.ends_with("/logs/follow");
    let timeout_secs = if path == "/api/v1/agent/update" {
        120
    } else if path.starts_with("/api/v1/security") || path.starts_with("/api/v1/websites") {
        25
    } else {
        10
    };
    let mut response = if is_sse {
        next.run(request).await
    } else {
        match tokio::time::timeout(
            std::time::Duration::from_secs(timeout_secs),
            next.run(request),
        )
        .await
        {
            Ok(response) => response,
            Err(_) => axum::response::IntoResponse::into_response(ApiError::Timeout),
        }
    };
    response
        .headers_mut()
        .insert("x-request-id", id.parse().unwrap());
    response
        .headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    tracing::info!(
        component = "syscraft-agent",
        request_id = %id,
        operation = %operation,
        duration_ms = start.elapsed().as_millis() as u64,
        result = response.status().as_u16(),
        "agent request"
    );
    response
}

async fn metrics_prometheus(State(state): State<AppState>) -> Response {
    let journal = state.operations.journal.lock().await;
    let mut status_counts = std::collections::BTreeMap::<String, usize>::new();
    for receipt in journal.operations.values() {
        *status_counts.entry(receipt.status.clone()).or_default() += 1;
    }
    let resource_count = journal.resources.len();
    drop(journal);

    let mut out = String::new();
    out.push_str("# HELP syscraft_agent_up SysCraft agent process availability.\n");
    out.push_str("# TYPE syscraft_agent_up gauge\n");
    out.push_str("syscraft_agent_up 1\n");
    out.push_str("# HELP syscraft_agent_build_info SysCraft agent build metadata.\n");
    out.push_str("# TYPE syscraft_agent_build_info gauge\n");
    out.push_str(&format!(
        "syscraft_agent_build_info{{version=\"{}\",protocol=\"{}\"}} 1\n",
        env!("CARGO_PKG_VERSION"),
        crate::remote::PROTOCOL_VERSION
    ));
    out.push_str("# HELP syscraft_agent_managed_resources Total tracked Docker resources.\n");
    out.push_str("# TYPE syscraft_agent_managed_resources gauge\n");
    out.push_str(&format!(
        "syscraft_agent_managed_resources {resource_count}\n"
    ));
    out.push_str("# HELP syscraft_agent_operations_total Tracked operations by status.\n");
    out.push_str("# TYPE syscraft_agent_operations_total gauge\n");
    for (status, count) in status_counts {
        out.push_str(&format!(
            "syscraft_agent_operations_total{{status=\"{status}\"}} {count}\n"
        ));
    }
    if let Some(m) = state.monitor.read("metrics") {
        if let Some(cpu) = m.get("cpu_percent").and_then(|v| v.as_f64()) {
            out.push_str("# HELP syscraft_agent_host_cpu_percent Host CPU utilization percent.\n");
            out.push_str("# TYPE syscraft_agent_host_cpu_percent gauge\n");
            out.push_str(&format!("syscraft_agent_host_cpu_percent {cpu:.2}\n"));
        }
        if let Some(mem) = m.get("memory_percent").and_then(|v| v.as_f64()) {
            out.push_str(
                "# HELP syscraft_agent_host_memory_percent Host memory utilization percent.\n",
            );
            out.push_str("# TYPE syscraft_agent_host_memory_percent gauge\n");
            out.push_str(&format!("syscraft_agent_host_memory_percent {mem:.2}\n"));
        }
        if let Some(disk) = m.get("disk_percent").and_then(|v| v.as_f64()) {
            out.push_str(
                "# HELP syscraft_agent_host_disk_percent Host root disk utilization percent.\n",
            );
            out.push_str("# TYPE syscraft_agent_host_disk_percent gauge\n");
            out.push_str(&format!("syscraft_agent_host_disk_percent {disk:.2}\n"));
        }
    }
    axum::response::Response::builder()
        .status(axum::http::StatusCode::OK)
        .header(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )
        .header(header::CACHE_CONTROL, "no-store")
        .body(axum::body::Body::from(out))
        .unwrap()
}

async fn submit(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<crate::operations::Receipt>, ApiError> {
    if body.len() > 65536 {
        return Err(ApiError::Validation);
    }
    let request_id = headers
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("none");
    let expires = headers
        .get("x-syscraft-expires")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    let signature = headers
        .get("x-syscraft-capability")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    state.operations.verify(expires, signature, &body)?;
    let receipt = crate::mutations::submit(state.operations, &body).await?;
    tracing::info!(
        component = "syscraft-agent",
        request_id = %request_id,
        operation_id = %receipt.id,
        resource_id = %receipt.resource_id,
        status = %receipt.status,
        "agent operation admitted"
    );
    Ok(Json(receipt))
}

async fn images() -> Result<Json<serde_json::Value>, ApiError> {
    crate::docker::inventory("images").await.map(Json)
}
async fn volumes() -> Result<Json<serde_json::Value>, ApiError> {
    crate::docker::inventory("volumes").await.map(Json)
}
async fn networks() -> Result<Json<serde_json::Value>, ApiError> {
    crate::docker::inventory("networks").await.map(Json)
}

async fn follow(
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    if query.keys().any(|key| key != "tail") {
        return Err(ApiError::Validation);
    }
    let tail = query
        .get("tail")
        .map(|v| v.parse::<u16>())
        .transpose()
        .map_err(|_| ApiError::Validation)?
        .unwrap_or(100);
    crate::docker::follow(id, tail).await
}

async fn website(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if uuid::Uuid::parse_str(&id).is_err() {
        return Err(ApiError::Validation);
    }
    crate::hosting::observe(&state.operations, &id)
        .await
        .map(Json)
}

async fn websites(State(state): State<AppState>) -> Result<Json<serde_json::Value>, ApiError> {
    let ids = state
        .operations
        .journal
        .lock()
        .await
        .websites
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    let mut items = vec![];
    for id in ids {
        items.push(serde_json::json!({"observation":crate::hosting::observe(&state.operations,&id).await?,"id":id}));
    }
    Ok(Json(serde_json::json!({"items":items})))
}

async fn proxy(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    crate::proxy::inspect(&state.operations, &id)
        .await
        .map(Json)
}

async fn database_probe(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.len() > 4096 {
        return Err(ApiError::Validation);
    }
    let expires = headers
        .get("x-syscraft-expires")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    let signature = headers
        .get("x-syscraft-capability")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    state.operations.verify(expires, signature, &body)?;
    let probe = serde_json::from_slice(&body).map_err(|_| ApiError::Validation)?;
    crate::databases::probe(&state.operations, probe)
        .await
        .map(Json)
}

async fn database_catalog(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.len() > 4096 {
        return Err(ApiError::Validation);
    }
    let expires = headers
        .get("x-syscraft-expires")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    let signature = headers
        .get("x-syscraft-capability")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    state.operations.verify(expires, signature, &body)?;
    let probe = serde_json::from_slice(&body).map_err(|_| ApiError::Validation)?;
    crate::databases::catalog(&state.operations, probe)
        .await
        .map(Json)
}

async fn security_managed(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    Ok(Json(
        crate::security::management::managed_observation(&state.operations, &id).await?,
    ))
}

async fn host_package_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.len() > 1024 {
        return Err(ApiError::Validation);
    }
    let expires = headers
        .get("x-syscraft-expires")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    let signature = headers
        .get("x-syscraft-capability")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    state.operations.verify(expires, signature, &body)?;
    let job = serde_json::from_slice(&body).map_err(|_| ApiError::Validation)?;
    let status = crate::host_packages::submit(job).await?;
    Ok(Json(serde_json::json!({ "status": status })))
}

async fn agent_update(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<crate::updater::AgentUpdateResponse>, ApiError> {
    if body.len() > 8192 {
        return Err(ApiError::Validation);
    }
    let expires = headers
        .get("x-syscraft-expires")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    let signature = headers
        .get("x-syscraft-capability")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    state.operations.verify(expires, signature, &body)?;
    let req: crate::updater::AgentUpdateRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::Validation)?;
    crate::updater::apply_update(&state.operations, req)
        .await
        .map(Json)
}

async fn agent_updates(
    State(state): State<AppState>,
) -> Result<Json<Vec<crate::updater::AgentUpdateRecord>>, ApiError> {
    let journal = state.operations.journal.lock().await;
    Ok(Json(journal.agent_updates.clone()))
}

async fn website_files_read(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let op = query.get("op").cloned().unwrap_or_else(|| "list".into());
    let path = query.get("path").cloned().unwrap_or_default();
    let root = crate::files::resolve_website_storage_root(&state.operations, &id).await?;
    match op.as_str() {
        "list" | "stat" => {
            let listed =
                tokio::task::spawn_blocking(move || crate::files::list_dir(&root, &id, &path))
                    .await
                    .map_err(|_| ApiError::Internal)??;
            Ok(Json(
                serde_json::to_value(listed).map_err(|_| ApiError::Internal)?,
            ))
        }
        "read" | "download" => {
            let download = op == "download";
            let content = tokio::task::spawn_blocking(move || {
                crate::files::read_file_content(&root, &id, &path, download)
            })
            .await
            .map_err(|_| ApiError::Internal)??;
            Ok(Json(
                serde_json::to_value(content).map_err(|_| ApiError::Internal)?,
            ))
        }
        _ => Err(ApiError::Validation),
    }
}

async fn website_files_mutate(
    State(state): State<AppState>,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> Result<Json<crate::files::FileEntry>, ApiError> {
    if body.len() > 2 * 1024 * 1024 {
        return Err(ApiError::Validation);
    }
    let expires = headers
        .get("x-syscraft-expires")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    let signature = headers
        .get("x-syscraft-capability")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    state.operations.verify(expires, signature, &body)?;
    let req: crate::files::FileMutationRequest =
        serde_json::from_slice(&body).map_err(|_| ApiError::Validation)?;
    let root = crate::files::resolve_website_storage_root(&state.operations, &id).await?;
    let entry = tokio::task::spawn_blocking(move || crate::files::apply_mutation(&root, &req))
        .await
        .map_err(|_| ApiError::Internal)??;
    Ok(Json(entry))
}
