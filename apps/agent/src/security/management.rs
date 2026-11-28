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
    RotateKey {
        bouncer_key: crate::backup::models::Secret,
        new_bouncer_key: crate::backup::models::Secret,
        expected_revision: u32,
        acknowledge_restart: bool,
    },
    Recover {
        recovery_of: String,
        bouncer_key: crate::backup::models::Secret,
        acknowledge_restart: bool,
    },
    Configure {
        policy: Box<super::policy::Policy>,
        expected_revision: u32,
        exclusions: Vec<String>,
        protected_sites: Vec<String>,
        protect_all: bool,
        acknowledge_restart: bool,
        bouncer_key: crate::backup::models::Secret,
    },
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
        if ip.to_canonical() != ip {
            return Err(ApiError::Validation);
        }
        return Ok(ip.to_string());
    }
    let net = value
        .parse::<ipnet::IpNet>()
        .map_err(|_| ApiError::Validation)?;
    if net.addr().to_canonical() != net.addr() {
        return Err(ApiError::Validation);
    }
    Ok(net.trunc().to_string())
}
impl Spec {
    pub fn kind(&self) -> &'static str {
        match self.request {
            Command::Install { .. } => "install",
            Command::Configure { .. } => "configure",
            Command::Block { .. } => "block",
            Command::Remove { .. } => "remove",
            Command::Recover { .. } => "recover",
            Command::RotateKey { .. } => "rotate_key",
        }
    }

    pub fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        if uuid::Uuid::parse_str(&self.server_id).is_err()
            || op.project_id != self.server_id
            || op.resource_id != component(&self.server_id, "security")
        {
            return Err(ApiError::Forbidden);
        }
        match &self.request {
            Command::RotateKey {
                bouncer_key,
                new_bouncer_key,
                acknowledge_restart,
                ..
            } => {
                let valid = |key: &str| {
                    key.len() == 64
                        && key
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                };
                if !acknowledge_restart
                    || !valid(&bouncer_key.0)
                    || !valid(&new_bouncer_key.0)
                    || bouncer_key.0 == new_bouncer_key.0
                {
                    return Err(ApiError::Validation);
                }
            }
            Command::Recover {
                recovery_of,
                bouncer_key,
                acknowledge_restart,
            } => {
                uuid::Uuid::parse_str(recovery_of).map_err(|_| ApiError::Validation)?;
                if !acknowledge_restart
                    || bouncer_key.0.len() != 64
                    || !bouncer_key.0.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err(ApiError::Validation);
                }
            }
            Command::Configure {
                policy,
                expected_revision,
                exclusions,
                protected_sites,
                acknowledge_restart,
                bouncer_key,
                ..
            } => {
                policy.validate()?;
                if !acknowledge_restart
                    || *expected_revision > 1_000_000
                    || exclusions.len() + protected_sites.len() > 1000
                    || bouncer_key.0.len() != 64
                    || !bouncer_key.0.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err(ApiError::Validation);
                }
                for id in exclusions.iter().chain(protected_sites) {
                    uuid::Uuid::parse_str(id).map_err(|_| ApiError::Validation)?;
                }
            }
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
pub(crate) async fn cli(
    store: &Store,
    server: &str,
    args: Vec<String>,
) -> Result<String, ApiError> {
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
        Command::RotateKey {
            bouncer_key,
            new_bouncer_key,
            expected_revision,
            ..
        } => {
            super::credentials::rotate(
                store,
                op,
                &bouncer_key.0,
                &new_bouncer_key.0,
                *expected_revision,
            )
            .await?;
        }
        Command::Recover {
            recovery_of,
            bouncer_key,
            ..
        } => {
            let previous = store
                .journal
                .lock()
                .await
                .operations
                .get(recovery_of)
                .cloned()
                .ok_or(ApiError::Forbidden)?;
            if previous.resource_id != op.resource_id
                || !previous.manual_intervention
                || !previous
                    .operation_kind
                    .as_deref()
                    .is_some_and(|s| s.starts_with("security_"))
            {
                return Err(ApiError::Forbidden);
            }
            let recovery_decision = store
                .journal
                .lock()
                .await
                .security_decisions
                .get(recovery_of)
                .cloned();
            let rotating = store
                .journal
                .lock()
                .await
                .security_key_rotation
                .get(&spec.server_id)
                .cloned();
            if let Some(rotating) = rotating {
                if rotating != *recovery_of {
                    return Err(ApiError::Forbidden);
                }
                super::credentials::recover(store, &spec.server_id, &bouncer_key.0).await?;
            } else if store
                .journal
                .lock()
                .await
                .security_configuration_previous
                .contains_key(&spec.server_id)
            {
                super::enforcement::recover(store, &spec.server_id).await?;
            } else if previous.operation_kind.as_deref() == Some("security_rotate_key") {
                super::credentials::recover(store, &spec.server_id, &bouncer_key.0).await?;
            } else if previous.operation_kind.as_deref() == Some("security_install") {
                let nested = Spec {
                    server_id: spec.server_id.clone(),
                    request: Command::Install {
                        bouncer_key: bouncer_key.clone(),
                    },
                };
                Box::pin(execute(store, op, &nested)).await?;
            } else if let Some(decision) = recovery_decision {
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
            } else {
                cli(store, &spec.server_id, vec!["lapi".into(), "status".into()]).await?;
            }
            let mut j = store.journal.lock().await;
            if let Some(decision) = j.security_decisions.get_mut(recovery_of) {
                decision.removed = true;
            }
            store.save(&j).await?;
        }
        Command::Configure {
            policy,
            expected_revision,
            exclusions,
            protected_sites,
            protect_all,
            bouncer_key,
            ..
        } => {
            {
                let j = store.journal.lock().await;
                for id in exclusions.iter().chain(protected_sites) {
                    let site = j.websites.get(id).ok_or(ApiError::Forbidden)?;
                    if site.server_id != spec.server_id || site.deleted {
                        return Err(ApiError::Forbidden);
                    }
                }
            }
            super::enforcement::configure(
                store,
                op,
                super::policy::Configuration {
                    policy: policy.as_ref().clone(),
                    revision: expected_revision + 1,
                    exclusions: exclusions.clone(),
                    protected_sites: protected_sites.clone(),
                    protect_all: *protect_all,
                },
                &bouncer_key.0,
            )
            .await?;
        }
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
                ("security-logs", "/var/log/syscraft"),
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
                    read_only: role == "security-logs",
                });
            }
            let mut c = config(
                label_name(&spec.server_id, "security"),
                IMAGE.into(),
                BTreeMap::from([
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
                .insert("io.syscraft.security".into(), "crowdsec".into());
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
            super::credentials::ensure_initial(store, &spec.server_id, &bouncer_key.0).await?;
        }
        Command::Block {
            target,
            seconds,
            reason,
            ..
        } => {
            let target_network = super::policy::network(target)?;
            if let Some(configuration) = store
                .journal
                .lock()
                .await
                .security_configuration
                .get(&spec.server_id)
            {
                for admin in &configuration.policy.administration_networks {
                    let network = super::policy::network(admin)?;
                    if network.contains(&target_network.addr())
                        || target_network.contains(&network.addr())
                    {
                        return Err(ApiError::Forbidden);
                    }
                }
            }
            let scenario = format!("syscraft:{}:{reason}", op.id);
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
    let receipt = j.operations.get_mut(&op.id).ok_or(ApiError::Internal)?;
    let result = receipt.result.get_or_insert_with(|| json!({}));
    result["security_command"] = json!("applied");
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
    let alerts = cli(
        store,
        server,
        vec![
            "alerts".into(),
            "list".into(),
            "--limit".into(),
            "100".into(),
            "-o".into(),
            "json".into(),
        ],
    )
    .await?;
    let alerts: Value = serde_json::from_str(&alerts).map_err(|_| ApiError::Internal)?;
    let active_decisions = safe_alerts(&decisions)
        .into_iter()
        .flat_map(|alert| alert["decisions"].as_array().cloned().unwrap_or_default())
        .take(1000)
        .collect::<Vec<_>>();
    let (configuration, recovery_required, manual_decisions) = {
        let j = store.journal.lock().await;
        (
            j.security_configuration.get(server).cloned(),
            j.security_configuration_previous.contains_key(server)
                || j.security_key_rotation.contains_key(server),
            j.security_decisions
                .iter()
                .filter(|(_, d)| {
                    d.server_id == server
                        && !d.removed
                        && d.confirmed
                        && decisions.as_array().into_iter().flatten().any(|alert| {
                            alert["decisions"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|current| {
                                    current["scenario"] == d.scenario
                                        && current["value"] == d.target
                                })
                        })
                })
                .map(|(id, d)| json!({"operation_id":id,"target":d.target}))
                .take(1000)
                .collect::<Vec<_>>(),
        )
    };
    let candidates = {
        let journal = store.journal.lock().await;
        ["security-config", "security-data"]
            .into_iter()
            .filter_map(|role| {
                journal
                    .resources
                    .get(&component(server, role))
                    .cloned()
                    .map(|resource| (role, resource))
            })
            .collect::<Vec<_>>()
    };
    let docker = connect()?;
    let mut volumes = vec![];
    for (role, resource) in candidates {
        if resource.project_id == server
            && resource.kind == "volume"
            && verify(&docker, &resource, store).await.is_ok()
        {
            volumes.push(json!({"role":role,"resource_id":resource.resource_id,"docker_id":resource.docker_id}));
        }
    }
    let health = super::health::observe(store, server).await;
    Ok(
        json!({"volumes":volumes,"health":health,"version":"1.8.1","lapi":lapi,"configuration":configuration,"recovery_required":recovery_required,"alerts":safe_alerts(&alerts),"decisions":active_decisions,"manual_decisions":manual_decisions}),
    )
}

fn safe_alerts(value: &Value) -> Vec<Value> {
    value.as_array().into_iter().flatten().take(1000).map(|alert| {
        let text=|value:&Value,max:usize| value.as_str().unwrap_or_default().chars().filter(|c|!c.is_control()).take(max).collect::<String>();
        let decisions=alert["decisions"].as_array().into_iter().flatten().take(1000).map(|d|json!({
            "id":d["id"].as_u64().unwrap_or(0),"value":text(&d["value"],200),"scope":text(&d["scope"],100),
            "origin":text(&d["origin"],100),"type":text(&d["type"],100),"duration":text(&d["duration"],100),"until":d["until"].as_str().map(|s|s.chars().take(100).collect::<String>()),"scenario":text(&d["scenario"],500),"simulated":d["simulated"].as_bool().unwrap_or(false)
        })).collect::<Vec<_>>();
        json!({"id":alert["id"].as_u64().unwrap_or(0),"scenario":text(&alert["scenario"],500),"source":text(&alert["source"]["value"],200),"created_at":text(&alert["created_at"],100),"decisions":decisions})
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projects_native_alerts_without_request_context_or_fabricated_decisions() {
        let alerts = safe_alerts(&json!([
            {"id":42,"scenario":"crowdsecurity/appsec-generic-test", "source":{"value":"2001:db8::1"},
             "created_at":"2026-10-31T12:00:00Z", "events":[{"password":"secret"}],
             "context":{"cookie":"session"}, "decisions":[]},
            {"id":43,"scenario":"manual", "source":{"value":"192.0.2.1"},
             "decisions":[{"id":1,"value":"192.0.2.1","scope":"Ip","origin":"cscli",
             "type":"ban","duration":"60s","scenario":"manual","simulated":false,
             "until":"2026-10-31T12:01:00Z","secret":"never-return"}]}
        ]));
        assert_eq!(alerts.len(), 2);
        assert_eq!(alerts[0]["source"], "2001:db8::1");
        assert_eq!(alerts[0]["decisions"], json!([]));
        assert_eq!(alerts[1]["decisions"][0]["until"], "2026-10-31T12:01:00Z");
        let output = serde_json::to_string(&alerts).unwrap();
        for private in [
            "password",
            "cookie",
            "context",
            "events",
            "secret",
            "never-return",
        ] {
            assert!(!output.contains(private));
        }
    }
    #[test]
    fn normalizes_networks_and_refuses_command_text() {
        assert_eq!(normalize("192.0.2.19/24").unwrap(), "192.0.2.0/24");
        assert_eq!(normalize("2001:0db8::1").unwrap(), "2001:db8::1");
        assert!(normalize("1.2.3.4;sh").is_err());
        assert!(normalize("::ffff:127.0.0.1").is_err());
        assert!(normalize("::ffff:0:0/96").is_err());
    }
}
