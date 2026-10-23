//! Explicit security capabilities. Administrative CLI access is confined to owned CrowdSec.
use crate::{
    docker::connect,
    error::ApiError,
    hosting::{component, config, exec, label_name, resource, start},
    mutations::{own, verify},
    operations::*,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
pub const IMAGE: &str = "crowdsecurity/crowdsec:v1.8.1";
const CLI: &str = "/usr/local/bin/cscli";
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Install {
        bouncer_key: crate::backup::models::Secret,
    },
    Block {
        target: String,
        seconds: u32,
        reason: String,
        acknowledge_broad: bool,
    },
    Remove {
        decision_operation: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    pub server_id: String,
    pub request: Command,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ManualDecision {
    pub server_id: String,
    pub target: String,
    pub scenario: String,
    pub removed: bool,
    #[serde(default)]
    pub confirmed: bool,
}
pub fn normalize(value: &str) -> Result<String, ApiError> {
    if let Ok(ip) = value.parse::<std::net::IpAddr>() {
        return Ok(ip.to_string());
    }
    let net = value
        .parse::<ipnet::IpNet>()
        .map_err(|_| ApiError::Validation)?;
    Ok(net.trunc().to_string())
}
impl Spec {
    pub fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        if uuid::Uuid::parse_str(&self.server_id).is_err()
            || op.project_id != self.server_id
            || op.resource_id != component(&self.server_id, "security")
        {
            return Err(ApiError::Forbidden);
        }
        match &self.request {
            Command::Install { bouncer_key } => {
                if bouncer_key.0.len() != 64
                    || !bouncer_key.0.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err(ApiError::Validation);
                }
            }
            Command::Block {
                target,
                seconds,
                reason,
                acknowledge_broad,
            } => {
                let normalized = normalize(target)?;
                if &normalized != target
                    || !(60..=604800).contains(seconds)
                    || reason.is_empty()
                    || reason.len() > 200
                    || reason.chars().any(char::is_control)
                {
                    return Err(ApiError::Validation);
                }
                if let Ok(net) = target.parse::<ipnet::IpNet>() {
                    let (min, broad) = if net.addr().is_ipv4() {
                        (8, 24)
                    } else {
                        (32, 64)
                    };
                    if net.prefix_len() < min || (net.prefix_len() < broad && !acknowledge_broad) {
                        return Err(ApiError::Validation);
                    }
                }
                let ip = target
                    .split('/')
                    .next()
                    .ok_or(ApiError::Validation)?
                    .parse::<std::net::IpAddr>()
                    .map_err(|_| ApiError::Validation)?;
                if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
                    return Err(ApiError::Validation);
                }
            }
            Command::Remove { decision_operation } => {
                uuid::Uuid::parse_str(decision_operation).map_err(|_| ApiError::Validation)?;
            }
        }
        Ok(())
    }
}
async fn cli(store: &Store, server: &str, args: Vec<String>) -> Result<String, ApiError> {
    let docker = connect()?;
    let owned = own(store, &component(server, "security"), "container").await?;
    verify(&docker, &owned, store).await?;
    let mut argv = vec![CLI.into()];
    argv.extend(args);
    tokio::time::timeout(
        std::time::Duration::from_secs(20),
        exec(&docker, &owned.docker_id, argv, vec![], None),
    )
    .await
    .map_err(|_| ApiError::Timeout)?
}
pub async fn execute(store: &Store, op: &Operation, spec: &Spec) -> Result<(), ApiError> {
    spec.validate(op)?;
    match &spec.request {
        Command::Install { bouncer_key } => {
            let docker = connect()?;
            // Unknown installations are never adopted, including stopped containers.
            let existing = docker
                .list_containers(Some(bollard::query_parameters::ListContainersOptions {
                    all: true,
                    ..Default::default()
                }))
                .await
                .map_err(crate::docker::docker_error)?;
            let managed = store
                .journal
                .lock()
                .await
                .resources
                .get(&component(&spec.server_id, "security"))
                .cloned();
            if existing.iter().any(|c| {
                c.image.as_deref().is_some_and(|i| {
                    i.split('@')
                        .next()
                        .unwrap_or(i)
                        .rsplit('/')
                        .next()
                        .unwrap_or(i)
                        .split(':')
                        .next()
                        == Some("crowdsec")
                }) && managed
                    .as_ref()
                    .is_none_or(|m| c.id.as_deref() != Some(&m.docker_id))
            }) {
                return Err(ApiError::Conflict);
            }
            if [
                "/etc/crowdsec/config.yaml",
                "/usr/local/bin/crowdsec",
                "/usr/bin/crowdsec",
            ]
            .iter()
            .any(|p| std::path::Path::new(p).exists())
            {
                return Err(ApiError::Conflict);
            }
            let network = resource(
                store,
                op,
                &spec.server_id,
                "security-network",
                Action::NetworkCreate {
                    name: label_name(&spec.server_id, "security-network"),
                },
            )
            .await?;
            let mut mounts = vec![];
            for (role, destination) in [
                ("security-config", "/etc/crowdsec"),
                ("security-data", "/var/lib/crowdsec/data"),
            ] {
                let volume = resource(
                    store,
                    op,
                    &spec.server_id,
                    role,
                    Action::VolumeCreate {
                        name: label_name(&spec.server_id, role),
                    },
                )
                .await?;
                mounts.push(Mount {
                    resource_id: volume.resource_id,
                    destination: destination.into(),
                    read_only: false,
                });
            }
            let mut c = config(
                label_name(&spec.server_id, "security"),
                IMAGE.into(),
                BTreeMap::from([
                    ("BOUNCER_KEY_ferrix".into(), bouncer_key.0.clone()),
                    ("COLLECTIONS".into(), "crowdsecurity/traefik".into()),
                    ("DISABLE_ONLINE_API".into(), "true".into()),
                    ("NO_HUB_UPGRADE".into(), "true".into()),
                ]),
                mounts,
                vec![network.resource_id],
                512,
                1.0,
            );
            c.labels
                .insert("io.ferrix.security".into(), "crowdsec".into());
            let container = resource(
                store,
                op,
                &spec.server_id,
                "security",
                Action::ContainerCreate {
                    config: Box::new(c),
                },
            )
            .await?;
            start(&docker, store, &container).await?;
            let mut ready = false;
            for _ in 0..45 {
                if cli(store, &spec.server_id, vec!["lapi".into(), "status".into()])
                    .await
                    .is_ok()
                {
                    ready = true;
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            if !ready {
                return Err(ApiError::Conflict);
            }
            let version = cli(store, &spec.server_id, vec!["version".into()]).await?;
            if !version.contains("1.8.1") {
                return Err(ApiError::Conflict);
            }
        }
        Command::Block {
            target,
            seconds,
            reason,
            ..
        } => {
            let scenario = format!("ferrix:{}:{reason}", op.id);
            {
                let mut j = store.journal.lock().await;
                j.security_decisions.insert(
                    op.id.clone(),
                    ManualDecision {
                        server_id: spec.server_id.clone(),
                        target: target.clone(),
                        scenario: scenario.clone(),
                        removed: false,
                        confirmed: false,
                    },
                );
                store.save(&j).await?;
            }
            cli(
                store,
                &spec.server_id,
                vec![
                    "decisions".into(),
                    "add".into(),
                    if target.contains('/') {
                        "--range"
                    } else {
                        "--ip"
                    }
                    .into(),
                    target.clone(),
                    "--duration".into(),
                    format!("{seconds}s"),
                    "--reason".into(),
                    scenario,
                ],
            )
            .await?;
            let mut j = store.journal.lock().await;
            j.security_decisions
                .get_mut(&op.id)
                .ok_or(ApiError::Internal)?
                .confirmed = true;
            store.save(&j).await?;
        }
        Command::Remove { decision_operation } => {
            let decision = store
                .journal
                .lock()
                .await
                .security_decisions
                .get(decision_operation)
                .cloned()
                .ok_or(ApiError::Forbidden)?;
            if decision.server_id != spec.server_id || decision.removed {
                return Err(ApiError::Forbidden);
            }
            cli(
                store,
                &spec.server_id,
                vec![
                    "decisions".into(),
                    "delete".into(),
                    "--origin".into(),
                    "cscli".into(),
                    "--scenario".into(),
                    decision.scenario,
                ],
            )
            .await?;
            let mut j = store.journal.lock().await;
            j.security_decisions
                .get_mut(decision_operation)
                .ok_or(ApiError::Internal)?
                .removed = true;
            store.save(&j).await?;
        }
    }
    let mut j = store.journal.lock().await;
    j.operations
        .get_mut(&op.id)
        .ok_or(ApiError::Internal)?
        .result = Some(json!({"security_command":"applied"}));
    store.save(&j).await
}
pub async fn managed_observation(store: &Store, server: &str) -> Result<Value, ApiError> {
    uuid::Uuid::parse_str(server).map_err(|_| ApiError::Validation)?;
    let version = cli(store, server, vec!["version".into()]).await?;
    if !version.contains("1.8.1") {
        return Err(ApiError::Conflict);
    }
    let lapi = cli(store, server, vec!["lapi".into(), "status".into()])
        .await
        .is_ok();
    let decisions = cli(
        store,
        server,
        vec![
            "decisions".into(),
            "list".into(),
            "--limit".into(),
            "1000".into(),
            "-o".into(),
            "json".into(),
        ],
    )
    .await?;
    let decisions: Value = serde_json::from_str(&decisions).map_err(|_| ApiError::Internal)?;
    Ok(
        json!({"version":"1.8.1","lapi":lapi,"alerts":safe_alerts(&decisions),"manual_decisions":store.journal.lock().await.security_decisions.iter().filter(|(_,d)|d.server_id==server && !d.removed && d.confirmed).map(|(id,d)|json!({"operation_id":id,"target":d.target})).collect::<Vec<_>>()}),
    )
}

fn safe_alerts(value: &Value) -> Vec<Value> {
    value.as_array().into_iter().flatten().take(1000).map(|alert| {
        let text=|value:&Value,max:usize| value.as_str().unwrap_or_default().chars().filter(|c|!c.is_control()).take(max).collect::<String>();
        let decisions=alert["decisions"].as_array().into_iter().flatten().take(1000).map(|d|json!({
            "id":d["id"].as_u64().unwrap_or(0),"value":text(&d["value"],200),"scope":text(&d["scope"],100),
            "origin":text(&d["origin"],100),"type":text(&d["type"],100),"duration":text(&d["duration"],100),"scenario":text(&d["scenario"],500),"simulated":d["simulated"].as_bool().unwrap_or(false)
        })).collect::<Vec<_>>();
        json!({"id":alert["id"].as_u64().unwrap_or(0),"scenario":text(&alert["scenario"],500),"source":text(&alert["source"]["value"],200),"created_at":text(&alert["created_at"],100),"decisions":decisions})
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalizes_networks_and_refuses_command_text() {
        assert_eq!(normalize("192.0.2.19/24").unwrap(), "192.0.2.0/24");
        assert_eq!(normalize("2001:0db8::1").unwrap(), "2001:db8::1");
        assert!(normalize("1.2.3.4;sh").is_err());
    }
}
