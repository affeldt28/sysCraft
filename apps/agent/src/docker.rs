use crate::error::ApiError;
use bollard::{
    Docker,
    container::LogOutput,
    query_parameters::{ListContainersOptions, LogsOptions, StatsOptions},
};
use futures_util::StreamExt;
use serde_json::{Value, json};

pub fn connect() -> Result<Docker, ApiError> {
    connect_with_timeout(3)
}
pub fn connect_with_timeout(timeout_secs: u64) -> Result<Docker, ApiError> {
    let socket =
        std::env::var("SYSCRAFT_DOCKER_SOCKET").unwrap_or_else(|_| "/var/run/docker.sock".into());
    connect_at_with_timeout(&socket, timeout_secs)
}
pub fn connect_at(socket: &str) -> Result<Docker, ApiError> {
    connect_at_with_timeout(socket, 3)
}
pub fn connect_at_with_timeout(socket: &str, timeout_secs: u64) -> Result<Docker, ApiError> {
    if !std::path::Path::new(socket).is_absolute() {
        return Err(ApiError::DockerUnavailable);
    }
    Docker::connect_with_socket(socket, timeout_secs, bollard::API_DEFAULT_VERSION)
        .map_err(|_| ApiError::DockerUnavailable)
}
pub(crate) async fn upload_file(
    docker: &Docker,
    id: &str,
    path: &str,
    name: &str,
    content: &[u8],
    mode: u32,
    (uid, gid): (u64, u64),
) -> Result<(), ApiError> {
    let mut archive = tar::Builder::new(Vec::new());
    let mut h = tar::Header::new_gnu();
    h.set_size(content.len() as u64);
    h.set_mode(mode);
    h.set_uid(uid);
    h.set_gid(gid);
    h.set_cksum();
    archive
        .append_data(&mut h, name, content)
        .map_err(|_| ApiError::Internal)?;
    let bytes = archive.into_inner().map_err(|_| ApiError::Internal)?;
    docker
        .upload_to_container(
            id,
            Some(bollard::query_parameters::UploadToContainerOptions {
                path: path.into(),
                ..Default::default()
            }),
            bollard::body_full(bytes.into()),
        )
        .await
        .map_err(docker_error)
}
pub fn valid_id(id: &str) -> Result<(), ApiError> {
    if !(12..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::Validation);
    }
    Ok(())
}
pub fn docker_error(error: bollard::errors::Error) -> ApiError {
    match error {
        bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        } => ApiError::NotFound,
        bollard::errors::Error::DockerResponseServerError {
            status_code: 400, ..
        } => ApiError::Validation,
        bollard::errors::Error::DockerResponseServerError {
            status_code: 401 | 403,
            ..
        } => ApiError::Forbidden,
        bollard::errors::Error::DockerResponseServerError {
            status_code: 409, ..
        } => ApiError::Conflict,
        _ => ApiError::DockerUnavailable,
    }
}
pub fn safe_labels(value: &Value) -> Value {
    let mut labels = serde_json::Map::new();
    for key in [
        "syscraft.managed",
        "io.syscraft.managed",
        "io.syscraft.resource-id",
        "io.syscraft.project-id",
        "com.docker.compose.service",
        "com.docker.compose.project",
    ] {
        if let Some(value) = value.get(key).and_then(Value::as_str) {
            labels.insert(key.into(), Value::String(value.chars().take(120).collect()));
        }
    }
    Value::Object(labels)
}
pub async fn list() -> Result<Value, ApiError> {
    list_from(connect()?).await
}
pub async fn list_from(docker: Docker) -> Result<Value, ApiError> {
    let containers = docker
        .list_containers(Some(ListContainersOptions {
            all: true,
            ..Default::default()
        }))
        .await
        .map_err(docker_error)?;
    let items:Vec<Value>=containers.into_iter().take(1000).map(|item| {
        let value=serde_json::to_value(item).unwrap_or_default();
        json!({"id":value["Id"],"name":value["Names"].as_array().and_then(|names|names.first()).and_then(Value::as_str).unwrap_or("unnamed").trim_start_matches('/'),
            "image":value["Image"],"status":value["Status"],"state":value["State"],"created":value["Created"],"ports":value["Ports"],"labels":safe_labels(&value["Labels"]),
            "health":value["Status"].as_str().and_then(|status| if status.contains("unhealthy"){Some("unhealthy")} else if status.contains("(healthy)"){Some("healthy")}else{None})})
    }).collect();
    Ok(json!({"status":"available","containers":items}))
}
pub fn map_details(value: Value) -> Value {
    json!({"id":value["Id"],"name":value["Name"],"image":value["Config"]["Image"],
        "state":{"status":value["State"]["Status"],"running":value["State"]["Running"],"started_at":value["State"]["StartedAt"],"health":value["State"]["Health"]["Status"]},
        "environment":value["Config"]["Env"].as_array().map(|env|env.iter().filter_map(Value::as_str).map(|entry|format!("{}=[REDACTED]",entry.split('=').next().unwrap_or("variable"))).collect::<Vec<_>>()),
        "labels":safe_labels(&value["Config"]["Labels"]),"restart_policy":value["HostConfig"]["RestartPolicy"]["Name"],
        "networks":value["NetworkSettings"]["Networks"].as_object().map(|networks|networks.iter().map(|(name,net)|json!({"name":name,"ip_address":net["IPAddress"]})).collect::<Vec<_>>()),
        "mounts":value["Mounts"].as_array().map(|mounts|mounts.iter().map(|mount|json!({"type":mount["Type"],"destination":mount["Destination"],"read_write":mount["RW"]})).collect::<Vec<_>>()),
        "limits":{"memory_bytes":value["HostConfig"]["Memory"],"nano_cpus":value["HostConfig"]["NanoCpus"]}})
}
pub async fn details(id: &str) -> Result<Value, ApiError> {
    valid_id(id)?;
    let item = connect()?
        .inspect_container(id, None)
        .await
        .map_err(docker_error)?;
    Ok(map_details(
        serde_json::to_value(item).map_err(|_| ApiError::Internal)?,
    ))
}
fn number(value: &Value) -> Option<f64> {
    value.as_f64()
}
pub fn map_stats(value: Value) -> Value {
    let cpu = &value["cpu_stats"];
    let prev = &value["precpu_stats"];
    let cpu_percent = number(&cpu["cpu_usage"]["total_usage"])
        .zip(number(&prev["cpu_usage"]["total_usage"]))
        .zip(number(&cpu["system_cpu_usage"]).zip(number(&prev["system_cpu_usage"])))
        .and_then(|((current, previous), (system, old_system))| {
            let cpus = number(&cpu["online_cpus"]).or_else(|| {
                cpu["cpu_usage"]["percpu_usage"]
                    .as_array()
                    .map(|values| values.len() as f64)
            })?;
            if current < previous || system <= old_system || cpus <= 0.0 {
                None
            } else {
                Some((current - previous) / (system - old_system) * cpus * 100.0)
            }
        });
    let memory = &value["memory_stats"];
    let cache = number(&memory["stats"]["inactive_file"])
        .or_else(|| number(&memory["stats"]["total_inactive_file"]));
    let memory_used = number(&memory["usage"]).map(|usage| (usage - cache.unwrap_or(0.0)).max(0.0));
    let networks = value["networks"].as_object().and_then(|networks| {
        if networks.is_empty() {
            return None;
        }
        networks.values().try_fold((0_u64, 0_u64), |(rx, tx), net| {
            Some((
                rx.saturating_add(net["rx_bytes"].as_u64()?),
                tx.saturating_add(net["tx_bytes"].as_u64()?),
            ))
        })
    });
    let block = value["blkio_stats"]["io_service_bytes_recursive"]
        .as_array()
        .and_then(|entries| {
            if entries.is_empty() {
                return None;
            }
            entries
                .iter()
                .try_fold((0_u64, 0_u64), |(read, write), entry| {
                    match entry["op"].as_str() {
                        Some("Read") => {
                            Some((read.saturating_add(entry["value"].as_u64()?), write))
                        }
                        Some("Write") => {
                            Some((read, write.saturating_add(entry["value"].as_u64()?)))
                        }
                        _ => Some((read, write)),
                    }
                })
        });
    json!({"timestamp":value["read"],"cpu_percent":cpu_percent,"memory_used_bytes":memory_used,"memory_limit_bytes":memory["limit"],"network_rx_bytes":networks.map(|v|v.0),"network_tx_bytes":networks.map(|v|v.1),"block_read_bytes":block.map(|v|v.0),"block_write_bytes":block.map(|v|v.1)})
}
pub async fn stats(id: &str) -> Result<Value, ApiError> {
    valid_id(id)?;
    let docker = connect()?;
    let mut stats = docker.stats(
        id,
        Some(StatsOptions {
            stream: false,
            one_shot: false,
        }),
    );
    let item = stats
        .next()
        .await
        .ok_or(ApiError::DockerUnavailable)?
        .map_err(docker_error)?;
    Ok(map_stats(
        serde_json::to_value(item).map_err(|_| ApiError::Internal)?,
    ))
}
pub async fn logs(id: &str, tail: u16) -> Result<Value, ApiError> {
    valid_id(id)?;
    if !(1..=500).contains(&tail) {
        return Err(ApiError::Validation);
    }
    let docker = connect()?;
    let mut stream = docker.logs(
        id,
        Some(LogsOptions {
            stdout: true,
            stderr: true,
            timestamps: true,
            tail: tail.to_string(),
            follow: false,
            ..Default::default()
        }),
    );
    let mut entries = Vec::new();
    let mut bytes = 0;
    let mut truncated = false;
    while let Some(item) = stream.next().await {
        let output = item.map_err(docker_error)?;
        let channel = match &output {
            LogOutput::StdErr { .. } => "stderr",
            LogOutput::StdOut { .. } => "stdout",
            _ => "console",
        };
        let raw = output.into_bytes();
        let remaining = 65536_usize.saturating_sub(bytes);
        let take = raw.len().min(remaining);
        entries.push(json!({"stream":channel,"message":String::from_utf8_lossy(&raw[..take])}));
        bytes += take;
        if take < raw.len() || bytes >= 65536 || entries.len() >= 1000 {
            truncated = true;
            break;
        }
    }
    Ok(json!({"entries":entries,"truncated":truncated}))
}

pub async fn inventory(kind: &str) -> Result<Value, ApiError> {
    use bollard::query_parameters::{ListImagesOptions, ListNetworksOptions, ListVolumesOptions};
    let docker = connect()?;
    let items: Vec<Value> = match kind {
        "images" => {
            let containers = docker
                .list_containers(Some(ListContainersOptions {
                    all: true,
                    ..Default::default()
                }))
                .await
                .map_err(docker_error)?;
            docker
                .list_images(None::<ListImagesOptions>)
                .await
                .map_err(docker_error)?
                .into_iter()
                .take(1000)
                .map(|i| {
                    let used: Vec<_> = containers
                        .iter()
                        .filter(|c| c.image_id.as_ref() == Some(&i.id))
                        .filter_map(|c| c.id.clone())
                        .collect();
                    json!({"id":i.id,"name":i.repo_tags.first().cloned().unwrap_or_else(||"untagged".into()),"kind":"image","tags":i.repo_tags,"size":i.size,"created":i.created.to_string(),"driver":null,"mountpoint":null,"subnets":[],"containers":used,"labels":{}})
                })
                .collect()
        }
        "volumes" => {
            let containers = docker
                .list_containers(Some(ListContainersOptions {
                    all: true,
                    ..Default::default()
                }))
                .await
                .map_err(docker_error)?;
            docker
                .list_volumes(None::<ListVolumesOptions>)
                .await
                .map_err(docker_error)?
                .volumes
                .unwrap_or_default()
                .into_iter()
                .take(1000)
                .map(|v| {
                    let used: Vec<_> = containers
                        .iter()
                        .filter(|c| {
                            c.mounts
                                .as_ref()
                                .is_some_and(|ms| ms.iter().any(|m| m.name.as_ref() == Some(&v.name)))
                        })
                        .filter_map(|c| c.id.clone())
                        .collect();
                    json!({"id":v.name,"name":v.name,"kind":"volume","tags":[],"size":null,"created":v.created_at,"driver":v.driver,"mountpoint":v.mountpoint,"subnets":[],"containers":used,"labels":safe_labels(&json!(v.labels))})
                })
                .collect()
        }
        "networks" => {
            let networks = docker
                .list_networks(None::<ListNetworksOptions>)
                .await
                .map_err(docker_error)?;
            let ids: Vec<String> = networks
                .into_iter()
                .take(1000)
                .map(|network| network.id.ok_or(ApiError::Internal))
                .collect::<Result<_, _>>()?;
            let mut stream = futures_util::stream::iter(ids.into_iter().map(|id| {
                let docker = &docker;
                async move {
                    let net = docker
                        .inspect_network(
                            &id,
                            None::<bollard::query_parameters::InspectNetworkOptions>,
                        )
                        .await
                        .map_err(docker_error)?;
                    let used: Vec<String> = net.containers.unwrap_or_default().into_keys().collect();
                    let subnets: Vec<String> = net
                        .ipam
                        .and_then(|i| i.config)
                        .unwrap_or_default()
                        .into_iter()
                        .filter_map(|c| c.subnet)
                        .collect();
                    Ok::<Value, ApiError>(json!({"id":id,"name":net.name.unwrap_or_default(),"kind":"network","tags":[],"size":null,"created":net.created,"driver":net.driver,"mountpoint":null,"subnets":subnets,"containers":used,"labels":safe_labels(&json!(net.labels))}))
                }
            }))
            .buffer_unordered(16);
            let mut values = Vec::new();
            while let Some(item) = stream.next().await {
                values.push(item?);
            }
            values
        }
        _ => return Err(ApiError::Validation),
    };
    Ok(json!({"items":items}))
}

pub async fn follow(
    id: String,
    tail: u16,
) -> Result<
    axum::response::sse::Sse<
        impl futures_util::Stream<Item = Result<axum::response::sse::Event, std::convert::Infallible>>,
    >,
    ApiError,
> {
    valid_id(&id)?;
    if !(1..=500).contains(&tail) {
        return Err(ApiError::Validation);
    }
    static SLOTS: std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>> =
        std::sync::OnceLock::new();
    let permit = SLOTS
        .get_or_init(|| std::sync::Arc::new(tokio::sync::Semaphore::new(16)))
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::Conflict)?;
    let docker = connect_with_timeout(330)?;
    docker
        .inspect_container(&id, None)
        .await
        .map_err(docker_error)?;
    let (tx, rx) = tokio::sync::mpsc::channel::<String>(16);
    tokio::spawn(async move {
        let _permit = permit;
        let mut logs = docker.logs(
            &id,
            Some(LogsOptions {
                stdout: true,
                stderr: true,
                timestamps: true,
                follow: true,
                tail: tail.to_string(),
                ..Default::default()
            }),
        );
        let deadline = tokio::time::sleep(std::time::Duration::from_secs(300));
        tokio::pin!(deadline);
        loop {
            tokio::select! {
             ()=tx.closed()=>break,
             ()=&mut deadline=>break,
             item=logs.next()=>{
              let Some(Ok(output))=item else{break};
              let channel=match &output{LogOutput::StdErr{..}=>"stderr",LogOutput::StdOut{..}=>"stdout",_=>"console"};
              let raw=output.into_bytes();
              for chunk in raw.chunks(16384){
               let value=json!({"stream":channel,"message":String::from_utf8_lossy(chunk)}).to_string();
               if tx.send(value).await.is_err(){return;}
              }
             }
            }
        }
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv()
            .await
            .map(|message| (Ok(axum::response::sse::Event::default().data(message)), rx))
    });
    Ok(axum::response::sse::Sse::new(stream).keep_alive(
        axum::response::sse::KeepAlive::default().interval(std::time::Duration::from_secs(10)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts_configuration_and_preserves_only_safe_fields() {
        let mapped = map_details(
            json!({"Config":{"Env":["PASSWORD=secret"],"Labels":{"token":"secret","syscraft.managed":"true"}},"HostConfig":{"Binds":["/secret:/x"]}}),
        );
        let text = mapped.to_string();
        assert!(!text.contains("secret"));
        assert!(text.contains("PASSWORD=[REDACTED]"));
    }
    #[test]
    fn calculates_cpu_delta_and_handles_missing_values() {
        let result = map_stats(
            json!({"cpu_stats":{"cpu_usage":{"total_usage":200},"system_cpu_usage":2000,"online_cpus":4},"precpu_stats":{"cpu_usage":{"total_usage":100},"system_cpu_usage":1000},"memory_stats":{"usage":1024,"stats":{"inactive_file":24},"limit":2048}}),
        );
        assert_eq!(result["cpu_percent"], 40.0);
        assert_eq!(result["memory_used_bytes"], 1000.0);
        assert!(map_stats(json!({}))["cpu_percent"].is_null());
    }
    #[test]
    fn rejects_arbitrary_container_paths() {
        assert!(valid_id("../../etc/passwd").is_err());
        assert!(valid_id(&"a".repeat(64)).is_ok());
    }
}
