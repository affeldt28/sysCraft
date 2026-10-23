//! Observational configuration findings; no container is changed by an assessment.
use serde_json::{Value, json};
pub fn assess(container: &Value) -> Vec<Value> {
    let mut findings = vec![];
    let mut add = |code: &str, severity: &str, message: &str| {
        findings.push(json!({"code":code,"severity":severity,"message":message}))
    };
    let host = &container["HostConfig"];
    if host["Privileged"] == true {
        add(
            "privileged",
            "critical",
            "Privileged execution grants broad host access. Recreate with narrowly scoped capabilities after checking application requirements.",
        );
    }
    if host["NetworkMode"] == "host" {
        add(
            "host_network",
            "warning",
            "Host networking bypasses normal container network isolation. Plan a private bridge migration.",
        );
    }
    if host["PidMode"] == "host" {
        add(
            "host_pid",
            "critical",
            "Host process access exposes host workloads. Review and recreate without host PID sharing.",
        );
    }
    for mount in container["Mounts"].as_array().into_iter().flatten() {
        let source = mount["Source"].as_str().unwrap_or("");
        if source.ends_with("docker.sock") || source.ends_with("podman.sock") {
            add(
                "engine_socket",
                "critical",
                "A container engine socket grants host-equivalent control, including when mounted read-only.",
            );
        } else if mount["Type"] == "bind" {
            add(
                "host_mount",
                "warning",
                "Host bind mount detected. Review its scope and write permissions before changing it.",
            );
        }
    }
    if host["CapAdd"].as_array().is_some_and(|v| {
        v.iter().any(|c| {
            matches!(
                c.as_str(),
                Some("ALL" | "SYS_ADMIN" | "SYS_PTRACE" | "NET_ADMIN")
            )
        })
    }) {
        add(
            "broad_capabilities",
            "critical",
            "Broad Linux capabilities are enabled. Review the application before narrowing them.",
        );
    }
    if host["Memory"].as_i64().unwrap_or(0) == 0 || host["NanoCpus"].as_i64().unwrap_or(0) == 0 {
        add(
            "resource_limits",
            "warning",
            "CPU or memory limits are missing. Set limits appropriate for the workload.",
        );
    }
    if container["Config"]["User"]
        .as_str()
        .is_none_or(|v| v.is_empty() || v == "root" || v == "0" || v.starts_with("0:"))
    {
        add(
            "root_user",
            "warning",
            "The configured runtime user is root. Check initialization requirements before selecting a non-root user.",
        );
    }
    if host["ReadonlyRootfs"] != true {
        add(
            "writable_root",
            "informational",
            "The root filesystem is writable. A read-only root requires application-specific writable mounts.",
        );
    }
    if host["PortBindings"]
        .as_object()
        .is_some_and(|p| !p.is_empty())
    {
        add(
            "published_ports",
            "informational",
            "Published ports are configured. Verify each exposure and prefer private application backends.",
        );
    }
    if !host["SecurityOpt"].as_array().is_some_and(|v| {
        v.iter().any(|v| {
            v.as_str()
                .is_some_and(|s| s.starts_with("no-new-privileges"))
        })
    }) {
        add(
            "privilege_escalation",
            "warning",
            "No-new-privileges is not configured. Review compatibility before enabling it.",
        );
    }
    findings
}
pub async fn observe() -> Result<Value, crate::error::ApiError> {
    let docker = crate::docker::connect()?;
    let list = docker
        .list_containers(Some(bollard::query_parameters::ListContainersOptions {
            all: true,
            ..Default::default()
        }))
        .await
        .map_err(crate::docker::docker_error)?;
    let truncated = list.len() > 100;
    let mut rows = vec![];
    for item in list.into_iter().take(100) {
        let Some(id) = item.id else {
            continue;
        };
        let inspected = docker
            .inspect_container(&id, None)
            .await
            .map_err(crate::docker::docker_error)?;
        let actual =
            serde_json::to_value(inspected).map_err(|_| crate::error::ApiError::Internal)?;
        rows.push(json!({"id":id,"findings":assess(&actual)}));
    }
    Ok(json!({"containers":rows,"truncated":truncated}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detects_host_equivalent_access_without_exposing_secrets() {
        let value = json!({"Config":{"Env":["PASSWORD=never-return"],"User":"root"},"HostConfig":{"Privileged":true,"NetworkMode":"host","Memory":0},"Mounts":[{"Source":"/var/run/docker.sock","Type":"bind"}]});
        let findings = assess(&value);
        assert!(findings.iter().any(|f| f["code"] == "engine_socket"));
        assert!(
            !serde_json::to_string(&findings)
                .unwrap()
                .contains("never-return")
        );
    }
}
