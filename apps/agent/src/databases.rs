//! Managed engine orchestration using the existing Docker ownership journal and operation queue.
use crate::{
    docker::{connect, docker_error},
    error::ApiError,
    hosting::{child, component, config, label_name, resource, start},
    mutations::{own, verify},
    operations::*,
};
use bollard::{Docker, query_parameters::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use syscraft_database::{
    client::{Client, Target},
    credentials::Password,
    models::{Engine, InstanceConfiguration},
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InstanceSpec {
    #[serde(default)]
    pub recovery_of: Option<String>,
    pub command: String,
    #[serde(default)]
    pub mutation: Option<crate::database_provisioning::LogicalOperation>,
    pub configuration: InstanceConfiguration,
    pub admin_password: String,
    pub monitor_password: String,
    pub bootstrap_password: Option<String>,
    pub acknowledge_dependencies: bool,
}
impl std::fmt::Debug for InstanceSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("InstanceSpec")
            .field("command", &self.command)
            .field("configuration", &self.configuration)
            .field("credentials", &"[REDACTED]")
            .finish()
    }
}
impl InstanceSpec {
    pub fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        self.configuration.validate()?;
        if op.project_id != op.resource_id
            || ![
                "deploy",
                "start",
                "stop",
                "restart",
                "delete",
                "inspect",
                "resources",
                "provision",
                "recover",
            ]
            .contains(&self.command.as_str())
        {
            return Err(ApiError::Validation);
        }
        fn generated(v: &str) -> bool {
            v.len() == 64
                && v.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }
        if !generated(&self.admin_password)
            || !generated(&self.monitor_password)
            || self.admin_password == self.monitor_password
            || self.bootstrap_password.as_ref().is_some_and(|v| {
                !generated(v) || v == &self.admin_password || v == &self.monitor_password
            })
            || (self.command == "deploy" && self.bootstrap_password.is_none())
            || (["stop", "restart", "delete", "resources"].contains(&self.command.as_str())
                && !self.acknowledge_dependencies)
        {
            return Err(ApiError::Validation);
        }
        if self.command == "provision" || self.command == "recover" {
            self.mutation
                .as_ref()
                .ok_or(ApiError::Validation)?
                .validate(self.configuration.engine)?;
        } else if self.mutation.is_some() {
            return Err(ApiError::Validation);
        }
        if self.command == "recover" {
            let original = self.recovery_of.as_ref().ok_or(ApiError::Validation)?;
            uuid::Uuid::parse_str(original).map_err(|_| ApiError::Validation)?;
            if !matches!(
                self.mutation,
                Some(
                    crate::database_provisioning::LogicalOperation::RotatePassword { .. }
                        | crate::database_provisioning::LogicalOperation::Permissions { .. }
                )
            ) {
                return Err(ApiError::Validation);
            }
        } else if let Some(original) = &self.recovery_of
            && (self.command != "deploy" || uuid::Uuid::parse_str(original).is_err())
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct InstanceRecord {
    pub configuration: InstanceConfiguration,
    pub initialized: bool,
    pub deleted: bool,
    pub steps: Vec<String>,
    // Only explicitly created objects may be mutated. Never adopt by name or Docker labels alone.
    #[serde(default)]
    pub databases: BTreeMap<String, String>,
    #[serde(default)]
    pub users: BTreeMap<String, String>,
    #[serde(default)]
    pub owners: BTreeMap<String, String>,
    #[serde(default)]
    pub grants: BTreeMap<String, syscraft_database::models::Permissions>,
    #[serde(default)]
    pub associations: BTreeMap<String, String>,
}
pub fn service_user(id: &str, monitor: bool) -> String {
    format!(
        "syscraft_{}_{}",
        if monitor { "monitor" } else { "provision" },
        id.replace('-', "")
    )
}
async fn record(store: &Store, id: &str) -> Result<InstanceRecord, ApiError> {
    store
        .journal
        .lock()
        .await
        .databases
        .get(id)
        .cloned()
        .ok_or(ApiError::Forbidden)
}
async fn step(store: &Store, op: &Operation, name: &str) -> Result<(), ApiError> {
    let mut journal = store.journal.lock().await;
    let record = journal
        .databases
        .get_mut(&op.resource_id)
        .ok_or(ApiError::Internal)?;
    if !record.steps.iter().any(|s| s == name) {
        record.steps.push(name.into());
    }
    let steps = record.steps.clone();
    if let Some(receipt) = journal.operations.get_mut(&op.id) {
        receipt.progress = (10 + steps.len() * 12).min(95) as u8;
        receipt.result = Some(json!({"steps":steps}));
    }
    store.save(&journal).await
}
pub(crate) async fn target(
    docker: &Docker,
    store: &Store,
    id: &str,
    engine: Engine,
) -> Result<(Owned, Option<Target>, Value), ApiError> {
    let container = own(store, &component(id, "database-instance"), "container").await?;
    let network = own(store, &component(id, "database-network"), "network").await?;
    let volume = own(store, &component(id, "database-storage"), "volume").await?;
    if [&container, &network, &volume]
        .iter()
        .any(|r| r.project_id != id)
    {
        return Err(ApiError::Forbidden);
    }
    verify(docker, &volume, store).await?;
    let net = verify(docker, &network, store).await?;
    let actual = verify(docker, &container, store).await?;
    let destination = match engine {
        Engine::Mariadb => "/var/lib/mysql",
        Engine::Postgres => "/var/lib/postgresql",
    };
    if !actual["Mounts"].as_array().is_some_and(|mounts| {
        mounts
            .iter()
            .any(|m| m["Name"] == volume.docker_id && m["Destination"] == destination)
    }) {
        return Err(ApiError::Conflict);
    }
    if let Some(neighbours) = net["Containers"].as_object() {
        let journal = store.journal.lock().await;
        if neighbours.keys().any(|id| {
            !journal.resources.values().any(|r| {
                r.kind == "container" && r.docker_id == *id && r.server_identity == store.identity
            })
        }) {
            return Err(ApiError::Forbidden);
        }
    }
    if actual["HostConfig"]["PortBindings"]
        .as_object()
        .is_some_and(|p| !p.is_empty())
    {
        return Err(ApiError::Forbidden);
    }
    let endpoints = actual["NetworkSettings"]["Networks"]
        .as_object()
        .ok_or(ApiError::Conflict)?;
    let endpoint = endpoints
        .values()
        .find(|v| v["NetworkID"].as_str() == Some(&network.docker_id))
        .ok_or(ApiError::Conflict)?;
    if net["Driver"] != "bridge" {
        return Err(ApiError::Forbidden);
    }
    let endpoint = if actual["State"]["Running"] == true {
        let ip = endpoint["IPAddress"]
            .as_str()
            .ok_or(ApiError::Conflict)?
            .parse()
            .map_err(|_| ApiError::Conflict)?;
        Some(Target::private_docker(ip, engine.port())?)
    } else {
        None
    };
    Ok((container, endpoint, actual))
}
// Only a fixed root-owned file in a newly allocated container layer. Never host paths or shell input.
async fn upload_bootstrap(docker: &Docker, id: &str, password: &str) -> Result<(), ApiError> {
    let mut archive = tar::Builder::new(Vec::new());
    let mut header = tar::Header::new_gnu();
    header.set_size(password.len() as u64);
    header.set_mode(0o600);
    header.set_uid(0);
    header.set_gid(0);
    header.set_cksum();
    archive
        .append_data(
            &mut header,
            "syscraft-bootstrap-password",
            password.as_bytes(),
        )
        .map_err(|_| ApiError::Internal)?;
    docker
        .upload_to_container(
            id,
            Some(UploadToContainerOptions {
                path: "/run".into(),
                ..Default::default()
            }),
            bollard::body_full(archive.into_inner().map_err(|_| ApiError::Internal)?.into()),
        )
        .await
        .map_err(docker_error)
}
pub async fn execute(store: &Store, op: &Operation, spec: &InstanceSpec) -> Result<(), ApiError> {
    spec.validate(op)?;
    let docker = connect()?;
    let id = &op.resource_id;
    let engine = spec.configuration.engine;
    let admin = Password::new(spec.admin_password.clone())?;
    let monitor = Password::new(spec.monitor_password.clone())?;
    if spec.command == "deploy" {
        {
            let mut journal = store.journal.lock().await;
            if let Some(previous) = journal.databases.get(id) {
                if previous.deleted
                    || serde_json::to_value(&previous.configuration).ok()
                        != serde_json::to_value(&spec.configuration).ok()
                {
                    return Err(ApiError::Conflict);
                }
            } else {
                journal.databases.insert(
                    id.clone(),
                    InstanceRecord {
                        configuration: spec.configuration.clone(),
                        initialized: false,
                        deleted: false,
                        steps: vec![],
                        databases: BTreeMap::new(),
                        users: BTreeMap::new(),
                        owners: BTreeMap::new(),
                        grants: BTreeMap::new(),
                        associations: BTreeMap::new(),
                    },
                );
                store.save(&journal).await?;
            }
        }
        let volume = resource(
            store,
            op,
            id,
            "database-storage",
            Action::VolumeCreate {
                name: label_name(id, "database-storage"),
            },
        )
        .await?;
        step(store, op, "persistent_storage").await?;
        resource(
            store,
            op,
            id,
            "database-network",
            Action::NetworkCreate {
                name: label_name(id, "database-network"),
            },
        )
        .await?;
        step(store, op, "private_network").await?;
        let mut cfg = config(
            label_name(id, "database-instance"),
            match engine {
                Engine::Mariadb => "mariadb:11.8",
                Engine::Postgres => "postgres:18",
            }
            .into(),
            BTreeMap::from([(
                match engine {
                    Engine::Mariadb => "MARIADB_ROOT_PASSWORD_FILE",
                    Engine::Postgres => "POSTGRES_PASSWORD_FILE",
                }
                .into(),
                "/run/syscraft-bootstrap-password".into(),
            )]),
            vec![Mount {
                resource_id: volume.resource_id,
                destination: match engine {
                    Engine::Mariadb => "/var/lib/mysql",
                    Engine::Postgres => "/var/lib/postgresql",
                }
                .into(),
                read_only: false,
            }],
            vec![component(id, "database-network")],
            spec.configuration.memory_mib,
            spec.configuration.cpu_cores,
        );
        cfg.command = match engine {
            Engine::Mariadb => vec![
                format!("--max-connections={}", spec.configuration.max_connections),
                "--character-set-server=utf8mb4".into(),
                "--collation-server=utf8mb4_unicode_ci".into(),
            ],
            Engine::Postgres => vec![
                "postgres".into(),
                "-c".into(),
                format!("max_connections={}", spec.configuration.max_connections),
                "-c".into(),
                format!("shared_buffers={}MB", spec.configuration.memory_mib / 4),
            ],
        };
        let container = resource(
            store,
            op,
            id,
            "database-instance",
            Action::ContainerCreate {
                config: Box::new(cfg),
            },
        )
        .await?;
        {
            let mut journal = store.journal.lock().await;
            if let Some(receipt) = journal.operations.get_mut(&op.id) {
                receipt.docker_id = Some(container.docker_id.clone());
            }
            store.save(&journal).await?;
        }
        let current = record(store, id).await?;
        if !current.steps.iter().any(|s| s == "bootstrap_started") {
            upload_bootstrap(
                &docker,
                &container.docker_id,
                spec.bootstrap_password
                    .as_deref()
                    .ok_or(ApiError::Validation)?,
            )
            .await?;
            step(store, op, "bootstrap_started").await?;
        }
        start(&docker, store, &container).await?;
        if !current.initialized {
            let bootstrap = Password::new(
                spec.bootstrap_password
                    .clone()
                    .ok_or(ApiError::Validation)?,
            )?;
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(120);
            loop {
                let (_, endpoint, _) = target(&docker, store, id, engine).await?;
                let endpoint = endpoint.ok_or(ApiError::Conflict)?;
                // Crash after account creation is ambiguous: do not change existing passwords or replay DDL.
                if let Ok(mut admin_client) =
                    Client::connect(engine, &endpoint, &service_user(id, false), &admin).await
                    && admin_client.health().await.is_ok()
                {
                    let mut probe =
                        Client::connect(engine, &endpoint, &service_user(id, true), &monitor)
                            .await?;
                    probe.health().await?;
                    break;
                }
                match Client::bootstrap(
                    engine,
                    &endpoint,
                    &bootstrap,
                    &service_user(id, false),
                    &admin,
                    &service_user(id, true),
                    &monitor,
                )
                .await
                {
                    Ok(()) => break,
                    Err(
                        syscraft_database::DatabaseError::Unavailable
                        | syscraft_database::DatabaseError::Authentication,
                    ) if tokio::time::Instant::now() < deadline => {
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            let mut journal = store.journal.lock().await;
            journal
                .databases
                .get_mut(id)
                .ok_or(ApiError::Internal)?
                .initialized = true;
            store.save(&journal).await?;
        }
        step(store, op, "authenticated_accounts").await?;
    } else {
        let current = record(store, id).await?;
        if current.deleted || !current.initialized || current.configuration.engine != engine {
            return Err(ApiError::Forbidden);
        }
        if ["stop", "restart", "delete", "resources"].contains(&spec.command.as_str())
            && !spec.acknowledge_dependencies
        {
            return Err(ApiError::Validation);
        }
        if spec.command == "delete" && (!current.databases.is_empty() || !current.users.is_empty())
        {
            return Err(ApiError::Conflict);
        }
        let container = own(store, &component(id, "database-instance"), "container").await?;
        if container.project_id != *id {
            return Err(ApiError::Forbidden);
        }
        let action = match spec.command.as_str() {
            "start" => Some(Action::ContainerStart),
            "stop" => Some(Action::ContainerStop),
            "restart" => Some(Action::ContainerRestart),
            "delete" => Some(Action::ContainerDelete),
            "resources" => Some(Action::ContainerResources {
                limits: Limits {
                    nano_cpus: (spec.configuration.cpu_cores * 1e9) as i64,
                    memory_bytes: spec.configuration.memory_mib as i64 * 1024 * 1024,
                },
            }),
            _ => None,
        };
        if spec.command == "resources"
            && spec.configuration.memory_mib < current.configuration.memory_mib
        {
            return Err(ApiError::Validation);
        }
        if spec.command == "resources"
            && (spec.configuration.version != current.configuration.version
                || spec.configuration.max_connections != current.configuration.max_connections)
        {
            return Err(ApiError::Validation);
        }
        if let Some(request) = action {
            crate::mutations::execute_internal(
                store,
                &child(
                    op,
                    id,
                    "database-instance",
                    request,
                    Some(container.docker_id),
                ),
                true,
            )
            .await?;
            if spec.command == "resources" {
                let mut journal = store.journal.lock().await;
                journal
                    .databases
                    .get_mut(id)
                    .ok_or(ApiError::Internal)?
                    .configuration = spec.configuration.clone();
                store.save(&journal).await?;
            }
        }
        if spec.command == "delete" {
            let mut journal = store.journal.lock().await;
            journal
                .databases
                .get_mut(id)
                .ok_or(ApiError::Internal)?
                .deleted = true;
            if let Some(r) = journal.operations.get_mut(&op.id) {
                r.result = Some(json!({"state":"deleted", "retained_storage":true}));
            }
            return store.save(&journal).await;
        }
    }
    let (_, endpoint, actual) = target(&docker, store, id, engine).await?;
    if spec.command == "provision" || spec.command == "recover" {
        return crate::database_provisioning::execute(
            store,
            op,
            spec,
            &endpoint.ok_or(ApiError::Conflict)?,
            spec.mutation.as_ref().ok_or(ApiError::Validation)?,
        )
        .await;
    }
    let running = actual["State"]["Running"] == true;
    let mut observation = json!({"state": if running { "unavailable" } else { "stopped" }, "container_id":actual["Id"], "hostname":label_name(id, "database-instance"), "port":engine.port(), "tls":false, "private":true, "health":null, "metrics":null, "steps":record(store,id).await?.steps});
    if running {
        let endpoint = endpoint.ok_or(ApiError::Conflict)?;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(120);
        loop {
            match Client::connect(engine, &endpoint, &service_user(id, true), &monitor).await {
                Ok(mut client) => {
                    observation["health"] = serde_json::to_value(client.health().await?)
                        .map_err(|_| ApiError::Internal)?;
                    observation["metrics"] = serde_json::to_value(client.metrics().await?)
                        .map_err(|_| ApiError::Internal)?;
                    observation["state"] = json!("ready");
                    break;
                }
                Err(_) if spec.command != "inspect" && tokio::time::Instant::now() < deadline => {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await
                }
                Err(error) => return Err(error.into()),
            }
        }
    }
    let mut journal = store.journal.lock().await;
    if let Some(receipt) = journal.operations.get_mut(&op.id) {
        receipt.result = Some(observation);
    }
    store.save(&journal).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credentials_do_not_appear_in_debug_and_operations_require_dependency_acknowledgement() {
        let spec = InstanceSpec {
            command: "stop".into(),
            mutation: None,
            recovery_of: None,
            configuration: InstanceConfiguration {
                engine: Engine::Mariadb,
                version: "11.8".into(),
                cpu_cores: 1.,
                memory_mib: 512,
                max_connections: 50,
            },
            admin_password: "a".repeat(64),
            monitor_password: "b".repeat(64),
            bootstrap_password: None,
            acknowledge_dependencies: false,
        };
        assert!(!format!("{spec:?}").contains(&"a".repeat(64)));
        let id = uuid::Uuid::new_v4().to_string();
        let op = Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: id.clone(),
            project_id: id,
            server_identity: "test".into(),
            docker_id: None,
            request: Action::ContainerStop,
        };
        assert!(spec.validate(&op).is_err());
        let mut allowed = spec;
        allowed.acknowledge_dependencies = true;
        assert!(allowed.validate(&op).is_ok());
        assert!(service_user(&op.resource_id, true).len() <= 63);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Probe {
    pub resource_id: String,
    pub server_identity: String,
    pub monitor_password: String,
}
pub async fn probe(store: &Store, input: Probe) -> Result<Value, ApiError> {
    if input.server_identity != store.identity || uuid::Uuid::parse_str(&input.resource_id).is_err()
    {
        return Err(ApiError::Forbidden);
    }
    let current = record(store, &input.resource_id).await?;
    if !current.initialized || current.deleted {
        return Err(ApiError::Forbidden);
    }
    let docker = connect()?;
    let (container, endpoint, actual) = target(
        &docker,
        store,
        &input.resource_id,
        current.configuration.engine,
    )
    .await?;
    let mut result = json!({"state":"stopped","container_id":container.docker_id,"hostname":label_name(&input.resource_id,"database-instance"),"port":current.configuration.engine.port(),"private":true,"tls":false,"health":null,"metrics":null,"container_metrics":null,"drift":[]});
    let mut drift = vec![];
    if actual["HostConfig"]["Memory"].as_i64()
        != Some(current.configuration.memory_mib as i64 * 1024 * 1024)
    {
        drift.push("memory_limit");
    }
    if actual["HostConfig"]["NanoCpus"].as_i64()
        != Some((current.configuration.cpu_cores * 1e9) as i64)
    {
        drift.push("cpu_limit");
    }
    result["drift"] = json!(drift);
    if let Some(endpoint) = endpoint {
        let mut monitor = Client::connect(
            current.configuration.engine,
            &endpoint,
            &service_user(&input.resource_id, true),
            &Password::new(input.monitor_password)?,
        )
        .await?;
        result["health"] =
            serde_json::to_value(monitor.health().await?).map_err(|_| ApiError::Internal)?;
        let expected = format!("{}.", current.configuration.version);
        if !result["health"]["version"]
            .as_str()
            .is_some_and(|v| v.starts_with(&expected))
        {
            drift.push("engine_version");
            result["drift"] = json!(drift);
        }
        result["metrics"] =
            serde_json::to_value(monitor.metrics().await?).map_err(|_| ApiError::Internal)?;
        result["container_metrics"] = crate::docker::stats(&container.docker_id)
            .await
            .unwrap_or(Value::Null);
        result["state"] = json!(if drift.is_empty() { "ready" } else { "drifted" });
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogProbe {
    pub resource_id: String,
    pub server_identity: String,
    pub admin_password: String,
    pub database_id: Option<String>,
}
pub async fn catalog(store: &Store, input: CatalogProbe) -> Result<Value, ApiError> {
    use syscraft_database::validation::Identifier;
    if input.server_identity != store.identity || uuid::Uuid::parse_str(&input.resource_id).is_err()
    {
        return Err(ApiError::Forbidden);
    }
    let current = record(store, &input.resource_id).await?;
    if !current.initialized || current.deleted {
        return Err(ApiError::Forbidden);
    }
    let engine = current.configuration.engine;
    let docker = connect()?;
    let (_, endpoint, _) = target(&docker, store, &input.resource_id, engine).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let mut client = Client::connect(
        engine,
        &endpoint,
        &service_user(&input.resource_id, false),
        &Password::new(input.admin_password.clone())?,
    )
    .await?;
    let names = client.list_databases().await?;
    let accounts = client.list_users().await?;
    let mut drift = vec![];
    let mut databases = vec![];
    let mut users = vec![];
    for (id, name) in &current.databases {
        let exists = names.contains(name);
        if !exists {
            drift.push(format!("database_missing:{id}"));
        }
        let information = if input.database_id.as_ref() == Some(id) && exists {
            Some(
                client
                    .database_information(&Identifier::new(engine, name)?)
                    .await?,
            )
        } else {
            None
        };
        databases.push(json!({"id":id,"name":name,"exists":exists,"information":information}));
    }
    for (id, identity) in &current.users {
        let (name, _host) = identity.split_once('@').ok_or(ApiError::Internal)?;
        let exists = accounts.contains(identity);
        if !exists {
            drift.push(format!("account_missing:{id}"));
        }
        users.push(json!({"id":id,"username":name,"exists":exists}));
    }
    if engine == Engine::Mariadb {
        for (key, policy) in &current.grants {
            if let Some((db_id, user_id)) = key.split_once(':')
                && let (
                    Some(db),
                    Some(identity),
                    syscraft_database::models::Permissions::Mariadb { privileges },
                ) = (
                    current.databases.get(db_id),
                    current.users.get(user_id),
                    policy,
                )
            {
                let (user, host) = identity.split_once('@').ok_or(ApiError::Internal)?;
                let actual = client
                    .maria_effective_permissions(
                        &Identifier::new(engine, db)?,
                        &Identifier::new(engine, user)?,
                        host,
                    )
                    .await?;
                let mut expected = privileges
                    .iter()
                    .map(|p| p.sql().to_string())
                    .collect::<Vec<_>>();
                expected.sort();
                if actual != expected {
                    drift.push(format!("permissions_changed:{key}"));
                }
            }
        }
    }

    if engine == Engine::Postgres
        && let Some(selected) = input.database_id.as_ref()
    {
        let name = Identifier::new(
            engine,
            current.databases.get(selected).ok_or(ApiError::Forbidden)?,
        )?;
        let owner_id = current.owners.get(selected).ok_or(ApiError::Forbidden)?;
        let owner = Identifier::new(
            engine,
            current
                .users
                .get(owner_id)
                .and_then(|v| v.split('@').next())
                .ok_or(ApiError::Forbidden)?,
        )?;
        let mut session = Client::connect_database(
            engine,
            &endpoint,
            &service_user(&input.resource_id, false),
            &Password::new(input.admin_password)?,
            &name,
        )
        .await?;
        for (key, policy) in current
            .grants
            .iter()
            .filter(|(key, _)| key.starts_with(&format!("{selected}:")))
        {
            let user_id = key.split_once(':').ok_or(ApiError::Internal)?.1;
            let user = Identifier::new(
                engine,
                current
                    .users
                    .get(user_id)
                    .and_then(|v| v.split('@').next())
                    .ok_or(ApiError::Forbidden)?,
            )?;
            if !session
                .audit_postgres_permissions(&name, &owner, &user, policy)
                .await?
            {
                drift.push(format!("permissions_changed:{key}"));
            }
        }
    }
    let external = names
        .into_iter()
        .filter(|n| !current.databases.values().any(|v| v == n))
        .collect::<Vec<_>>();
    Ok(json!({"databases":databases,"users":users,"drift":drift,"external_read_only":external}))
}
