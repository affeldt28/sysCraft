use crate::error::ApiError;
use bollard::{
    Docker,
    container::LogOutput,
    query_parameters::{ListContainersOptions, LogsOptions, StatsOptions},
};
use futures_util::StreamExt;
use serde_json::{Value, json};

pub fn connect() -> Result<Docker, ApiError> {
    let socket =
        std::env::var("FERRIX_DOCKER_SOCKET").unwrap_or_else(|_| "/var/run/docker.sock".into());
    connect_at(&socket)
}
pub fn connect_at(socket: &str) -> Result<Docker, ApiError> {
    if !std::path::Path::new(socket).is_absolute() {
        return Err(ApiError::DockerUnavailable);
    }
    Docker::connect_with_socket(socket, 3, bollard::API_DEFAULT_VERSION)
        .map_err(|_| ApiError::DockerUnavailable)
}
pub fn valid_id(id: &str) -> Result<(), ApiError> {
    if !(12..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::Validation);
    }
    Ok(())
}
fn docker_error(error: bollard::errors::Error) -> ApiError {
    match error {
        bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        } => ApiError::NotFound,
        _ => ApiError::DockerUnavailable,
    }
}
pub fn safe_labels(value: &Value) -> Value {
    let mut labels = serde_json::Map::new();
    for key in [
        "ferrix.managed",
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
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts_configuration_and_preserves_only_safe_fields() {
        let mapped = map_details(
            json!({"Config":{"Env":["PASSWORD=secret"],"Labels":{"token":"secret","ferrix.managed":"true"}},"HostConfig":{"Binds":["/secret:/x"]}}),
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
