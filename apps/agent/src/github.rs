//! GitHub workloads run in containers. Only the trusted deployment controller receives Docker access.
use crate::{
    docker::connect,
    error::ApiError,
    hosting::{Runtime, WebsiteRecord, WebsiteSpec, component, label_name},
    mutations::verify,
    operations::{Operation, Owned, Store, image, name},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Configuration {
    pub installation_id: u64,
    pub repository_id: u64,
    pub repository: String,
    pub branch: String,
    pub root: String,
    pub build_image: String,
    pub build_command: String,
    pub output: String,
    pub compose_file: String,
    pub service: String,
    pub port: u16,
    pub auto_deploy: bool,
}
fn relative(path: &str) -> bool {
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
pub fn validate_runtime(runtime: &Runtime) -> Result<(), ApiError> {
    let c = runtime.github.as_ref().ok_or(ApiError::Validation)?;
    let parts: Vec<_> = c.repository.split('/').collect();
    if !["github-static", "github-compose"].contains(&runtime.r#type.as_str())
        || c.installation_id == 0
        || c.repository_id == 0
        || parts.len() != 2
        || parts.iter().any(|part| !name(part))
        || c.branch.is_empty()
        || c.branch.len() > 200
        || c.branch.starts_with('-')
        || c.branch.contains("..")
        || !c
            .branch
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))
        || !relative(&c.root)
        || !relative(&c.output)
        || !relative(&c.compose_file)
        || !name(&c.service)
        || c.service.len() > 63
        || c.service.contains('.')
        || c.port == 0
        || !image(&c.build_image)
        || c.build_command.is_empty()
        || c.build_command.len() > 2000
        || c.build_command.contains('\0')
        || !runtime.cpu_cores.is_finite()
        || !(0.1..=16.).contains(&runtime.cpu_cores)
        || !(256..=16384).contains(&runtime.memory_mib)
        || !["no", "always", "on-failure", "unless-stopped"]
            .contains(&runtime.restart_policy.as_str())
    {
        return Err(ApiError::Validation);
    }
    Ok(())
}
pub fn validate(spec: &WebsiteSpec, op: &Operation) -> Result<(), ApiError> {
    if uuid::Uuid::parse_str(&spec.server_id).is_err()
        || op.project_id != op.resource_id
        || spec.managed_database.is_some()
        || spec.purge_database
        || spec.hostnames.is_empty()
        || spec.hostnames.len() > 2
        || spec.hostnames.iter().any(|v| !crate::hosting::hostname(v))
        || !["deploy", "configure", "start", "stop", "restart", "delete"]
            .contains(&spec.command.as_str())
        || spec.wordpress_command.is_some()
        || spec.slug.is_some()
        || (spec.purge_data && (spec.command != "delete" || !spec.acknowledge_no_backup))
        || (spec.command == "configure" && !spec.acknowledge_no_backup)
        || (["deploy", "configure"].contains(&spec.command.as_str())
            && spec
                .github_token
                .as_ref()
                .is_none_or(|v| v.is_empty() || v.len() > 16384 || v.contains(['\0', '\n', '\r'])))
    {
        return Err(ApiError::Validation);
    }
    Ok(())
}

pub async fn execute(store: &Store, op: &Operation, spec: &WebsiteSpec) -> Result<(), ApiError> {
    if std::env::var("SYSCRAFT_CONTAINER").as_deref() != Ok("1") {
        return Err(ApiError::Forbidden);
    }
    let docker = connect()?;
    let current = store
        .journal
        .lock()
        .await
        .websites
        .get(&op.resource_id)
        .cloned()
        .ok_or(ApiError::NotFound)?;
    if current.deleted {
        return Err(ApiError::Conflict);
    }
    let port = std::env::var("SYSCRAFT_HOSTING_HTTP_PORT")
        .unwrap_or_else(|_| "8080".into())
        .parse()
        .map_err(|_| ApiError::Validation)?;
    if ["deploy", "configure"].contains(&spec.command.as_str()) {
        crate::proxy::ensure(
            store,
            op,
            &spec.server_id,
            &crate::proxy::Settings {
                http_port: crate::proxy::http_port(store, &spec.server_id, port).await?,
                https_port: std::env::var("SYSCRAFT_HOSTING_HTTPS_PORT")
                    .unwrap_or_else(|_| "8443".into())
                    .parse()
                    .map_err(|_| ApiError::Validation)?,
                access_logs: false,
                acme: None,
            },
        )
        .await?;
    }
    let known: Vec<_> = store
        .journal
        .lock()
        .await
        .resources
        .values()
        .filter(|r| r.project_id == op.resource_id)
        .cloned()
        .collect();
    for owned in &known {
        verify(&docker, owned, store).await?;
    }
    let input = json!({
        "id": op.resource_id, "operation": op.id, "command": spec.command,
        "configuration": spec.runtime.github, "runtime_type": spec.runtime.r#type,
        "token": spec.github_token, "purge": spec.purge_data,
        "memory": spec.runtime.memory_mib, "cpu": spec.runtime.cpu_cores,
        "restart": spec.runtime.restart_policy, "edge_network": label_name(&spec.server_id, "base"),
        "known": known,
    });
    let runner_path = std::env::var("SYSCRAFT_GITHUB_RUNNER")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "/workspace/ops/github/runner.py".into());
    let mut child = tokio::process::Command::new("python3")
        .arg(&runner_path)
        .env("SYSCRAFT_CONTAINER", "1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ApiError::Internal)?;
    let mut stdin = child.stdin.take().ok_or(ApiError::Internal)?;
    stdin
        .write_all(input.to_string().as_bytes())
        .await
        .map_err(|_| ApiError::Internal)?;
    drop(stdin);
    let mut stdout = child.stdout.take().ok_or(ApiError::Internal)?;
    let (exit_status, output_bytes) =
        tokio::time::timeout(std::time::Duration::from_secs(300), async {
            use tokio::io::AsyncReadExt;
            let mut buf = Vec::new();
            let mut chunk = [0_u8; 8192];
            loop {
                let n = stdout
                    .read(&mut chunk)
                    .await
                    .map_err(|_| ApiError::Internal)?;
                if n == 0 {
                    break;
                }
                if buf.len() + n > 131072 {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Err(ApiError::Conflict);
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            let status = child.wait().await.map_err(|_| ApiError::Internal)?;
            Ok((status, buf))
        })
        .await
        .map_err(|_| ApiError::Timeout)??;
    let result: Value = serde_json::from_slice(&output_bytes).map_err(|_| ApiError::Conflict)?;
    let mut owned_resources = Vec::new();
    for item in result["resources"].as_array().ok_or(ApiError::Conflict)? {
        let role = item["role"].as_str().ok_or(ApiError::Conflict)?;
        let owned = Owned {
            resource_id: component(&op.resource_id, role),
            project_id: op.resource_id.clone(),
            server_identity: op.server_identity.clone(),
            kind: item["kind"].as_str().ok_or(ApiError::Conflict)?.into(),
            docker_id: item["id"].as_str().ok_or(ApiError::Conflict)?.into(),
            digest: None,
        };
        verify(&docker, &owned, store).await?;
        owned_resources.push(owned);
    }
    {
        let mut journal = store.journal.lock().await;
        if (spec.command == "delete" && exit_status.success()) || result.get("roles").is_some() {
            journal
                .resources
                .retain(|_, r| r.project_id != op.resource_id);
        }
        for owned in owned_resources {
            journal.resources.insert(owned.resource_id.clone(), owned);
        }
        if let Some(site) = journal.websites.get_mut(&op.resource_id) {
            site.retained_database = false;
            if let Some(steps) = result["steps"].as_array() {
                site.steps = steps
                    .iter()
                    .filter_map(|s| s.as_str().map(String::from))
                    .collect();
            }
            if exit_status.success() {
                site.runtime = spec.runtime.clone();
                if ["deploy", "configure"].contains(&spec.command.as_str()) {
                    site.deployment =
                        Some(json!({"commit":result["commit"],"services":result["services"]}));
                }
                if spec.command == "delete" {
                    site.deleted = true;
                    site.retained_data = !spec.purge_data;
                }
            }
        }
        store.save(&journal).await?;
    }
    if !exit_status.success() {
        return Err(ApiError::Conflict);
    }
    if ["deploy", "configure"].contains(&spec.command.as_str()) {
        crate::proxy::apply_website(store, &spec.server_id, &op.resource_id, &spec.hostnames)
            .await?;
        crate::hosting::step(store, op, "hostname_route").await?;
    } else if spec.command == "delete"
        && let Ok(proxy) =
            crate::mutations::own(store, &component(&spec.server_id, "proxy"), "container").await
    {
        verify(&docker, &proxy, store).await?;
        crate::hosting::upload(
            &docker,
            &proxy.docker_id,
            "/etc/traefik/dynamic",
            &format!("site-{}.yaml", op.resource_id),
            b"{}",
        )
        .await?;
    }
    let site = store.journal.lock().await.websites[&op.resource_id].clone();
    let observation = observe(store, &op.resource_id, &site).await?;
    let mut journal = store.journal.lock().await;
    if let Some(receipt) = journal.operations.get_mut(&op.id) {
        receipt.result = Some(observation);
    }
    store.save(&journal).await
}

pub async fn observe(store: &Store, id: &str, site: &WebsiteRecord) -> Result<Value, ApiError> {
    let resources: Vec<_> = store
        .journal
        .lock()
        .await
        .resources
        .values()
        .filter(|r| r.project_id == id)
        .cloned()
        .collect();
    let mut status = if site.deleted {
        "deleted"
    } else {
        "provisioning"
    };
    let mut running = 0;
    let mut stopped = 0;
    let mut unhealthy = false;
    if !site.deleted && !resources.is_empty() {
        match connect() {
            Ok(docker) => {
                for owned in resources.iter().filter(|r| r.kind == "container") {
                    match verify(&docker, owned, store).await {
                        Ok(actual) => {
                            if actual["State"]["Running"] == true {
                                running += 1;
                            } else {
                                stopped += 1;
                            }
                            unhealthy |= actual["State"]["Health"]["Status"] == "unhealthy";
                        }
                        Err(ApiError::NotFound) => {
                            stopped += 1;
                        }
                        Err(error) => return Err(error),
                    }
                }
                status = if running == 0 && stopped == 0 {
                    "missing"
                } else if running == 0 {
                    "stopped"
                } else if stopped > 0 || unhealthy {
                    "unhealthy"
                } else {
                    "running"
                };
            }
            Err(_) => status = "unavailable",
        }
    }
    Ok(json!({
        "status":status,"healthy":if status == "running" { Some(true) } else { None },
        "container_id":resources.iter().find(|r| r.resource_id == component(id,"wordpress")).filter(|_| !site.deleted).map(|r| &r.docker_id),
        "network_id":resources.iter().find(|r| r.kind == "network").map(|r| &r.docker_id),
        "volume_id":null,"database_name":"","database_user":"",
        "http_port":crate::proxy::http_port(store,&site.server_id,8080).await?,
        "runtime":site.runtime,"steps":site.steps,"wordpress":null,"drift":[],
        "retained_data":site.retained_data,"retained_database":false,"deployment":site.deployment,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_paths_outside_repository() {
        for path in ["../data", "/etc", "a/../../b", "https://github.com", "a//b"] {
            assert!(!relative(path));
        }
        for path in [".", "apps/web", "dist", "docker/compose.yaml"] {
            assert!(relative(path));
        }
    }
}
