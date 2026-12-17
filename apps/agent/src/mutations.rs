use crate::{docker::docker_error, error::ApiError, operations::*};
use bollard::{
    Docker,
    models::{ContainerSummary, VolumeCreateRequest},
    query_parameters::*,
};
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(crate) fn model<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, ApiError> {
    serde_json::from_value(value).map_err(|_| ApiError::Internal)
}
pub(crate) fn tags(op: &Operation) -> BTreeMap<String, String> {
    BTreeMap::from([
        ("io.syscraft.managed".into(), "true".into()),
        ("io.syscraft.resource-id".into(), op.resource_id.clone()),
        ("io.syscraft.project-id".into(), op.project_id.clone()),
    ])
}
pub(crate) async fn persist_owned(
    store: &Store,
    op: &Operation,
    kind: &str,
    id: String,
    digest: Option<String>,
) -> Result<Owned, ApiError> {
    let owned = Owned {
        resource_id: op.resource_id.clone(),
        project_id: op.project_id.clone(),
        server_identity: store.identity.clone(),
        kind: kind.into(),
        docker_id: id.clone(),
        digest: digest.clone(),
    };
    let mut journal = store.journal.lock().await;
    journal
        .resources
        .insert(op.resource_id.clone(), owned.clone());
    if let Some(r) = journal.operations.get_mut(&op.id) {
        r.docker_id = Some(id);
        r.digest = digest;
        r.progress = 70;
    }
    store.save(&journal).await?;
    Ok(owned)
}
pub(crate) async fn own(store: &Store, id: &str, kind: &str) -> Result<Owned, ApiError> {
    let journal = store.journal.lock().await;
    let owned = journal.resources.get(id).ok_or(ApiError::Forbidden)?;
    if owned.kind != kind || owned.server_identity != store.identity {
        return Err(ApiError::Forbidden);
    }
    Ok(owned.clone())
}
pub(crate) async fn verify(
    docker: &Docker,
    owned: &Owned,
    store: &Store,
) -> Result<Value, ApiError> {
    let value = match owned.kind.as_str() {
        "container" => serde_json::to_value(
            docker
                .inspect_container(&owned.docker_id, None)
                .await
                .map_err(docker_error)?,
        ),
        "volume" => serde_json::to_value(
            docker
                .inspect_volume(&owned.docker_id)
                .await
                .map_err(docker_error)?,
        ),
        "network" => serde_json::to_value(
            docker
                .inspect_network(&owned.docker_id, None::<InspectNetworkOptions>)
                .await
                .map_err(docker_error)?,
        ),
        "image" => {
            let value = serde_json::to_value(
                docker
                    .inspect_image(&owned.docker_id)
                    .await
                    .map_err(docker_error)?,
            )
            .map_err(|_| ApiError::Internal)?;
            if value["Id"].as_str() != Some(&owned.docker_id) {
                return Err(ApiError::Forbidden);
            }
            return Ok(value);
        }
        _ => return Err(ApiError::Forbidden),
    }
    .map_err(|_| ApiError::Internal)?;
    let (labels, id) = match owned.kind.as_str() {
        "container" => (&value["Config"]["Labels"], &value["Id"]),
        "volume" => (&value["Labels"], &value["Name"]),
        _ => (&value["Labels"], &value["Id"]),
    };
    let labels: BTreeMap<String, String> =
        serde_json::from_value(labels.clone()).map_err(|_| ApiError::Forbidden)?;
    if !labels_match(
        &labels,
        owned,
        &store.identity,
        id.as_str().unwrap_or_default(),
    ) {
        return Err(ApiError::Forbidden);
    }
    Ok(value)
}
fn attached_to(container: &Value, network_id: &str, network_name: &str) -> bool {
    container["NetworkSettings"]["Networks"]
        .as_object()
        .is_some_and(|networks| {
            networks.iter().any(|(name, endpoint)| {
                name == network_name || endpoint["NetworkID"].as_str() == Some(network_id)
            })
        })
}
fn registry_matches(reference: &str, address: &str) -> bool {
    let first = reference.split('/').next().unwrap_or_default();
    let registry = if reference.contains('/')
        && (first.contains('.') || first.contains(':') || first == "localhost")
    {
        first
    } else {
        "docker.io"
    };
    let configured = address
        .strip_prefix("https://")
        .unwrap_or(address)
        .trim_end_matches('/');
    let configured = match configured {
        "index.docker.io/v1" | "index.docker.io" | "registry-1.docker.io" => "docker.io",
        other => other,
    };
    !configured.is_empty() && !configured.contains('/') && registry.eq_ignore_ascii_case(configured)
}
pub(crate) async fn pull(
    docker: &Docker,
    reference: &str,
    credential_ref: &Option<String>,
) -> Result<(String, Option<String>), ApiError> {
    let credentials = if let Some(reference) = credential_ref {
        let key = format!(
            "SYSCRAFT_REGISTRY_{}",
            reference.to_ascii_uppercase().replace('-', "_")
        );
        Some(
            serde_json::from_str::<bollard::auth::DockerCredentials>(
                &std::env::var(key).map_err(|_| ApiError::Forbidden)?,
            )
            .map_err(|_| ApiError::Forbidden)?,
        )
    } else {
        None
    };
    if credentials.as_ref().is_some_and(|config| {
        !registry_matches(
            reference,
            config.serveraddress.as_deref().unwrap_or_default(),
        )
    }) {
        return Err(ApiError::Forbidden);
    }
    let mut stream = docker.create_image(
        Some(CreateImageOptions {
            from_image: Some(reference.into()),
            ..Default::default()
        }),
        None,
        credentials,
    );
    while let Some(item) = stream.next().await {
        let item = item.map_err(docker_error)?;
        if item.error_detail.is_some() {
            return Err(ApiError::Conflict);
        }
    }
    let item = docker
        .inspect_image(reference)
        .await
        .map_err(docker_error)?;
    let id = item.id.ok_or(ApiError::Internal)?;
    let digest = item
        .repo_digests
        .and_then(|d| d.first().cloned())
        .or_else(|| Some(id.clone()));
    Ok((id, digest))
}
async fn containers(docker: &Docker) -> Result<Vec<ContainerSummary>, ApiError> {
    docker
        .list_containers(Some(ListContainersOptions {
            all: true,
            ..Default::default()
        }))
        .await
        .map_err(docker_error)
}
pub fn container_body(
    config: &ContainerConfig,
    image: &str,
    labels: BTreeMap<String, String>,
    mounts: Vec<Value>,
    networks: BTreeMap<String, Value>,
) -> Value {
    let mut exposed = serde_json::Map::new();
    let mut bindings = serde_json::Map::new();
    for port in &config.ports {
        let key = format!("{}/{}", port.container, port.protocol);
        exposed.insert(key.clone(), json!({}));
        bindings.insert(
            key,
            json!([{"HostIp":"0.0.0.0","HostPort":port.host.to_string()}]),
        );
    }
    let network_mode = networks
        .keys()
        .next()
        .cloned()
        .unwrap_or_else(|| "bridge".into());
    let mut value = json!({"Image":image,"Env":config.environment.iter().map(|(k,v)|format!("{k}={v}")).collect::<Vec<_>>(),"Labels":labels,"ExposedPorts":exposed,
 "HostConfig":{"Privileged":false,"CapDrop":["ALL"],"SecurityOpt":["no-new-privileges:true"],"NetworkMode":network_mode,"PortBindings":bindings,"Mounts":mounts,"NanoCpus":config.limits.nano_cpus,"Memory":config.limits.memory_bytes,"MemorySwap":config.limits.memory_bytes,"RestartPolicy":{"Name":config.restart_policy}},"NetworkingConfig":{"EndpointsConfig":networks}});
    if !config.command.is_empty() {
        value["Cmd"] = json!(config.command);
    }
    if !config.healthcheck.is_empty() {
        value["Healthcheck"] = json!({"Test":std::iter::once("CMD").chain(config.healthcheck.iter().map(String::as_str)).collect::<Vec<_>>(),"Interval":30_000_000_000_i64,"Timeout":5_000_000_000_i64,"Retries":3,"StartPeriod":10_000_000_000_i64});
    }
    value
}
pub async fn execute(store: &Store, op: &Operation) -> Result<(), ApiError> {
    if let Action::SecurityOperation { spec } = &op.request {
        return Box::pin(crate::security::management::execute(store, op, spec)).await;
    }
    if let Action::BackupOperation { spec } = &op.request {
        return Box::pin(crate::backup::coordinator::execute(store, op, spec)).await;
    }
    if let Action::DatabaseOperation { spec } = &op.request {
        return Box::pin(crate::databases::execute(store, op, spec)).await;
    }
    if let Action::WebsiteOperation { spec } = &op.request {
        return Box::pin(crate::hosting::execute(store, op, spec)).await;
    }
    if let Action::GitDeployOperation { spec } = &op.request {
        return Box::pin(crate::git_deploy::execute(store, op, spec)).await;
    }
    if let Action::ProxyOperation { spec } = &op.request {
        return Box::pin(crate::proxy::execute(store, op, spec)).await;
    }
    execute_internal(store, op, false).await
}
pub(crate) async fn execute_internal(
    store: &Store,
    op: &Operation,
    hosting: bool,
) -> Result<(), ApiError> {
    let socket =
        std::env::var("SYSCRAFT_DOCKER_SOCKET").unwrap_or_else(|_| "/var/run/docker.sock".into());
    if !std::path::Path::new(&socket).is_absolute() {
        return Err(ApiError::DockerUnavailable);
    }
    let docker = Docker::connect_with_socket(&socket, 190, bollard::API_DEFAULT_VERSION)
        .map_err(|_| ApiError::DockerUnavailable)?;
    match &op.request {
        Action::ContainerCreate { config } => {
            let existing = containers(&docker).await?;
            if existing.iter().any(|c| {
                c.names
                    .as_ref()
                    .is_some_and(|ns| ns.iter().any(|n| n.trim_start_matches('/') == config.name))
                    || c.ports.as_ref().is_some_and(|ports| {
                        ports.iter().any(|p| {
                            config.ports.iter().any(|wanted| {
                                p.public_port == Some(wanted.host)
                                    && p.typ
                                        .as_ref()
                                        .is_some_and(|typ| typ.to_string() == wanted.protocol)
                            })
                        })
                    })
            }) {
                return Err(ApiError::Conflict);
            }
            let mut mounts = Vec::new();
            let mut networks = BTreeMap::new();
            for mount in &config.mounts {
                let owned = own(store, &mount.resource_id, "volume").await?;
                if owned.project_id != op.project_id {
                    return Err(ApiError::Forbidden);
                }
                verify(&docker, &owned, store).await?;
                mounts.push(json!({"Type":"volume","Source":owned.docker_id,"Target":mount.destination,"ReadOnly":mount.read_only,"VolumeOptions":{"NoCopy":true}}));
            }
            for network in &config.networks {
                let owned = own(store, network, "network").await?;
                if owned.project_id != op.project_id {
                    return Err(ApiError::Forbidden);
                }
                let actual = verify(&docker, &owned, store).await?;
                let name = actual["Name"]
                    .as_str()
                    .ok_or(ApiError::Internal)?
                    .to_owned();
                networks.insert(name, json!({"NetworkID":owned.docker_id}));
            }
            let image = match docker.inspect_image(&config.image).await {
                Ok(image) => (
                    image.id.ok_or(ApiError::Internal)?,
                    image.repo_digests.and_then(|v| v.first().cloned()),
                ),
                Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => pull(&docker, &config.image, &None).await?,
                Err(e) => return Err(docker_error(e)),
            };
            let mut labels = config.labels.clone();
            labels.extend(tags(op));
            let result = docker
                .create_container(
                    Some(CreateContainerOptions {
                        name: Some(config.name.clone()),
                        ..Default::default()
                    }),
                    model({
                        let mut body = container_body(config, &image.0, labels, mounts, networks);
                        if hosting
                            && config
                                .labels
                                .get("syscraft.backup-helper")
                                .is_some_and(|v| v == "isolated")
                        {
                            body["HostConfig"]["NetworkMode"] = json!("none");
                        }
                        if hosting {
                            body["HostConfig"]["CapAdd"] = json!([
                                "CHOWN",
                                "DAC_OVERRIDE",
                                "FOWNER",
                                "SETUID",
                                "SETGID",
                                "NET_BIND_SERVICE"
                            ]);
                            if config.image.starts_with("wordpress:cli-") {
                                body["User"] = json!("33:33");
                                body["HostConfig"]["CapAdd"] = json!([]);
                            }

                            if let Some(mounts) = body["HostConfig"]["Mounts"].as_array_mut() {
                                for mount in mounts {
                                    mount["VolumeOptions"]["NoCopy"] = json!(false);
                                }
                            }
                        }
                        body
                    })?,
                )
                .await
                .map_err(docker_error)?;
            persist_owned(
                store,
                op,
                "container",
                result.id.clone(),
                image.1.or(Some(image.0)),
            )
            .await?;
            if hosting {
                return Ok(());
            }
            docker
                .start_container(&result.id, None::<StartContainerOptions>)
                .await
                .map_err(docker_error)?;
            let actual = docker
                .inspect_container(&result.id, None)
                .await
                .map_err(docker_error)?;
            if actual.state.and_then(|s| s.running) != Some(true) {
                return Err(ApiError::Conflict);
            }
        }
        Action::VolumeCreate { name } => {
            match docker.inspect_volume(name).await {
                Ok(_) => return Err(ApiError::Conflict),
                Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => {}
                Err(e) => return Err(docker_error(e)),
            }
            let mut volume = json!({"Name":name,"Driver":"local","Labels":tags(op)});
            if let Some(root) = std::env::var_os("SYSCRAFT_VOLUME_ROOT") {
                let root_path = std::path::PathBuf::from(root);
                if root_path.exists()
                    && std::fs::symlink_metadata(&root_path)
                        .map_err(|_| ApiError::Conflict)?
                        .file_type()
                        .is_symlink()
                {
                    return Err(ApiError::Forbidden);
                }
                let path = root_path.join(name);
                tokio::fs::create_dir_all(&path)
                    .await
                    .map_err(|_| ApiError::Conflict)?;
                volume["DriverOpts"] = json!({"type":"none","o":"bind","device":path});
            }
            let result = docker
                .create_volume(model::<VolumeCreateRequest>(volume)?)
                .await
                .map_err(docker_error)?;
            if tags(op)
                .iter()
                .any(|(key, value)| result.labels.get(key) != Some(value))
            {
                return Err(ApiError::Forbidden);
            }
            persist_owned(store, op, "volume", result.name, None).await?;
        }
        Action::NetworkCreate { name } => {
            if ["bridge", "host", "none"].contains(&name.as_str())
                || docker
                    .list_networks(None::<ListNetworksOptions>)
                    .await
                    .map_err(docker_error)?
                    .iter()
                    .any(|n| n.name.as_ref() == Some(name))
            {
                return Err(ApiError::Conflict);
            }
            // Docker IPAM allocates a non-overlapping bridge subnet; arbitrary drivers/options/IPAM are not accepted.
            let result=docker.create_network(model(json!({"Name":name,"Driver":"bridge","Internal":false,"Attachable":false,"Labels":tags(op)}))?).await.map_err(docker_error)?;
            persist_owned(store, op, "network", result.id, None).await?;
        }
        Action::ImagePull {
            reference,
            credential_ref,
        } => {
            // Existing local images remain external. Pulling a tag is never automatic adoption.
            match docker.inspect_image(reference).await {
                Ok(_) => return Err(ApiError::Conflict),
                Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => {}
                Err(e) => return Err(docker_error(e)),
            }
            let before = docker
                .list_images(None::<ListImagesOptions>)
                .await
                .map_err(docker_error)?;
            let (id, digest) = pull(&docker, reference, credential_ref).await?;
            if before.iter().any(|image| image.id == id) {
                return Err(ApiError::Forbidden);
            }
            persist_owned(store, op, "image", id, digest).await?;
        }
        _ => {
            let kind = match &op.request {
                Action::VolumeDelete => "volume",
                Action::NetworkDelete
                | Action::NetworkConnect { .. }
                | Action::NetworkDisconnect { .. } => "network",
                Action::ImageDelete => "image",
                _ => "container",
            };
            let owned = own(store, &op.resource_id, kind).await?;
            if op.docker_id.as_ref() != Some(&owned.docker_id) || owned.project_id != op.project_id
            {
                return Err(ApiError::Forbidden);
            }
            let actual = verify(&docker, &owned, store).await?;
            let id = &owned.docker_id;
            match &op.request {
                Action::ContainerStart => {
                    if actual["State"]["Running"] != true {
                        docker
                            .start_container(id, None::<StartContainerOptions>)
                            .await
                            .map_err(docker_error)?;
                    }
                }
                Action::ContainerStop => {
                    if actual["State"]["Running"] == true {
                        docker
                            .stop_container(
                                id,
                                Some(StopContainerOptions {
                                    t: Some(10),
                                    ..Default::default()
                                }),
                            )
                            .await
                            .map_err(docker_error)?;
                    }
                }
                Action::ContainerRestart => {
                    docker
                        .restart_container(
                            id,
                            Some(RestartContainerOptions {
                                t: Some(10),
                                ..Default::default()
                            }),
                        )
                        .await
                        .map_err(docker_error)?;
                }
                Action::ContainerDelete => {
                    if actual["State"]["Running"] == true {
                        return Err(ApiError::Conflict);
                    }
                    docker
                        .remove_container(
                            id,
                            Some(RemoveContainerOptions {
                                force: false,
                                v: false,
                                ..Default::default()
                            }),
                        )
                        .await
                        .map_err(docker_error)?;
                }
                Action::ContainerResources { limits } => {
                    let body = json!({"NanoCpus":limits.nano_cpus,"Memory":limits.memory_bytes,"MemorySwap":limits.memory_bytes});
                    docker
                        .update_container(id, model(body)?)
                        .await
                        .map_err(docker_error)?;
                }
                Action::VolumeDelete => {
                    let used = containers(&docker).await?.iter().any(|container| {
                        container.mounts.as_ref().is_some_and(|mounts| {
                            mounts.iter().any(|mount| mount.name.as_ref() == Some(id))
                        })
                    });
                    if used {
                        return Err(ApiError::Conflict);
                    }
                    docker
                        .remove_volume(id, Some(RemoveVolumeOptions { force: false }))
                        .await
                        .map_err(docker_error)?;
                }
                Action::NetworkDelete => {
                    if actual["Driver"] != "bridge"
                        || ["bridge", "host", "none"]
                            .contains(&actual["Name"].as_str().unwrap_or_default())
                        || actual["Containers"]
                            .as_object()
                            .is_some_and(|containers| !containers.is_empty())
                    {
                        return Err(ApiError::Conflict);
                    }
                    let network_name = actual["Name"].as_str().unwrap_or_default();
                    if containers(&docker)
                        .await?
                        .iter()
                        .any(|container| attached_to(&json!(container), id, network_name))
                    {
                        return Err(ApiError::Conflict);
                    }
                    docker.remove_network(id).await.map_err(docker_error)?;
                }
                Action::ImageDelete => {
                    if containers(&docker)
                        .await?
                        .iter()
                        .any(|container| container.image_id.as_ref() == Some(id))
                    {
                        return Err(ApiError::Conflict);
                    }
                    docker
                        .remove_image(
                            id,
                            Some(RemoveImageOptions {
                                force: false,
                                noprune: true,
                                ..Default::default()
                            }),
                            None,
                        )
                        .await
                        .map_err(docker_error)?;
                }
                Action::NetworkConnect {
                    container_resource_id,
                }
                | Action::NetworkDisconnect {
                    container_resource_id,
                } => {
                    if actual["Driver"] != "bridge"
                        || ["bridge", "host", "none"]
                            .contains(&actual["Name"].as_str().unwrap_or_default())
                    {
                        return Err(ApiError::Forbidden);
                    }
                    let container = own(store, container_resource_id, "container").await?;
                    if container.project_id != op.project_id {
                        return Err(ApiError::Forbidden);
                    }
                    let container_actual = verify(&docker, &container, store).await?;
                    let network_name = actual["Name"].as_str().unwrap_or_default();
                    // Include configured attachments of stopped containers as well as active endpoints.
                    let mut neighbours: std::collections::BTreeSet<String> = actual["Containers"]
                        .as_object()
                        .map(|items| items.keys().cloned().collect())
                        .unwrap_or_default();
                    for item in containers(&docker).await? {
                        if attached_to(&json!(item), id, network_name)
                            && let Some(id) = item.id
                        {
                            neighbours.insert(id);
                        }
                    }
                    {
                        for docker_id in &neighbours {
                            let neighbour = store
                                .journal
                                .lock()
                                .await
                                .resources
                                .values()
                                .find(|owned| {
                                    owned.kind == "container"
                                        && owned.docker_id == *docker_id
                                        && owned.server_identity == store.identity
                                })
                                .cloned()
                                .ok_or(ApiError::Forbidden)?;
                            if neighbour.project_id != op.project_id {
                                return Err(ApiError::Forbidden);
                            }
                            verify(&docker, &neighbour, store).await?;
                        }
                    }
                    let attached = attached_to(&container_actual, id, network_name);
                    if matches!(op.request, Action::NetworkConnect { .. }) {
                        if !attached {
                            docker
                                .connect_network(
                                    id,
                                    model(json!({"Container":container.docker_id}))?,
                                )
                                .await
                                .map_err(docker_error)?;
                        }
                    } else if attached {
                        docker
                            .disconnect_network(
                                id,
                                model(json!({"Container":container.docker_id,"Force":false}))?,
                            )
                            .await
                            .map_err(docker_error)?;
                    }
                }
                _ => return Err(ApiError::Validation),
            }
        }
    }
    // Confirm the observed result, rather than assuming a successful HTTP response is sufficient.
    let owned = store
        .journal
        .lock()
        .await
        .resources
        .get(&op.resource_id)
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    let post = verify(&docker, &owned, store).await;
    let confirmed = match &op.request {
        Action::ContainerDelete
        | Action::VolumeDelete
        | Action::NetworkDelete
        | Action::ImageDelete => match post {
            Err(ApiError::NotFound) => true,
            Err(error) => return Err(error),
            Ok(_) => false,
        },
        Action::ContainerCreate { .. } | Action::ContainerStart | Action::ContainerRestart => {
            post?["State"]["Running"] == true
        }
        Action::ContainerStop => post?["State"]["Running"] == false,
        Action::ContainerResources { limits } => {
            let actual = post?;
            actual["HostConfig"]["Memory"].as_i64() == Some(limits.memory_bytes)
                && actual["HostConfig"]["NanoCpus"].as_i64() == Some(limits.nano_cpus)
        }
        Action::NetworkConnect {
            container_resource_id,
        }
        | Action::NetworkDisconnect {
            container_resource_id,
        } => {
            let container = own(store, container_resource_id, "container").await?;
            let actual = post?;
            let container_actual = verify(&docker, &container, store).await?;
            let attached = attached_to(
                &container_actual,
                &owned.docker_id,
                actual["Name"].as_str().unwrap_or_default(),
            );
            attached == matches!(op.request, Action::NetworkConnect { .. })
        }
        _ => {
            post?;
            true
        }
    };
    if !confirmed {
        return Err(ApiError::Conflict);
    }
    Ok(())
}
pub async fn submit(store: Store, body: &[u8]) -> Result<Receipt, ApiError> {
    let op: Operation = serde_json::from_slice(body).map_err(|_| ApiError::Validation)?;
    op.validate(&store.identity)?;
    let hash = fingerprint(body);
    let mut journal = store.journal.lock().await;
    if let Some(receipt) = journal.operations.get(&op.id) {
        if receipt.fingerprint != hash {
            return Err(ApiError::Conflict);
        }
        if receipt.status != "Interrupted" && !receipt.manual_intervention {
            return Ok(receipt.clone());
        }
        let receipt = receipt.clone();
        drop(journal);
        return reconcile(&store, &op, receipt).await;
    }
    if matches!(
        op.request,
        Action::ContainerCreate { .. }
            | Action::VolumeCreate { .. }
            | Action::NetworkCreate { .. }
            | Action::ImagePull { .. }
    ) && journal.resources.contains_key(&op.resource_id)
    {
        return Err(ApiError::Forbidden);
    }
    // All mutations on an agent are serialized, including resource attachment dependencies and name/port checks.
    if journal.operations.values().any(|r| r.status == "Running") {
        return Err(ApiError::Conflict);
    }
    let recovery_kind = match &op.request {
        Action::WebsiteOperation { spec }
            if ["deploy", "configure"].contains(&spec.command.as_str()) =>
        {
            Some(format!("website_{}", spec.command))
        }
        _ => None,
    };
    let database_recovery = match &op.request {
        Action::DatabaseOperation { spec } if spec.recovery_of.is_some() => {
            let previous = journal
                .operations
                .get(spec.recovery_of.as_ref().ok_or(ApiError::Validation)?)
                .ok_or(ApiError::Forbidden)?;
            let expected = format!(
                "database_{}",
                spec.mutation
                    .as_ref()
                    .map(|m| m.kind())
                    .unwrap_or(&spec.command)
            );
            if previous.resource_id != op.resource_id
                || !previous.manual_intervention
                || previous.operation_kind.as_ref() != Some(&expected)
            {
                return Err(ApiError::Forbidden);
            }
            Some(previous.id.clone())
        }
        _ => None,
    };
    let security_recovery = match &op.request {
        Action::SecurityOperation { spec } => match &spec.request {
            crate::security::management::Command::Recover { recovery_of, .. } => {
                let prior = journal
                    .operations
                    .get(recovery_of)
                    .ok_or(ApiError::Forbidden)?;
                if prior.resource_id != op.resource_id
                    || !prior.manual_intervention
                    || !prior
                        .operation_kind
                        .as_deref()
                        .is_some_and(|s| s.starts_with("security_"))
                {
                    return Err(ApiError::Forbidden);
                }
                Some(recovery_of.clone())
            }
            _ => None,
        },
        _ => None,
    };
    let database_inspection =
        matches!(&op.request,Action::DatabaseOperation{spec} if spec.command=="inspect");
    if journal.operations.values().any(|r| {
        r.resource_id == op.resource_id
            && r.manual_intervention
            && !database_inspection
            && database_recovery.as_ref() != Some(&r.id)
            && security_recovery.as_ref() != Some(&r.id)
            && (recovery_kind.is_none() || r.operation_kind != recovery_kind)
    }) {
        return Err(ApiError::Conflict);
    }
    let receipt = Receipt {
        operation_kind: match &op.request {
            Action::SecurityOperation { spec } => Some(format!("security_{}", spec.kind())),
            Action::DatabaseOperation { spec } => Some(format!(
                "database_{}",
                spec.mutation
                    .as_ref()
                    .map(|m| m.kind())
                    .unwrap_or(&spec.command)
            )),
            Action::WebsiteOperation { spec } => Some(format!("website_{}", spec.command)),
            Action::GitDeployOperation { spec } => Some(format!("git_{}", spec.command)),
            _ => None,
        },
        id: op.id.clone(),
        resource_id: op.resource_id.clone(),
        status: "Running".into(),
        progress: 10,
        code: None,
        docker_id: None,
        digest: None,
        manual_intervention: false,
        fingerprint: hash,
        result: None,
    };
    journal.record_operation(receipt.clone());
    store.save(&journal).await?;
    drop(journal);
    tokio::spawn(async move {
        let result =
            tokio::time::timeout(std::time::Duration::from_secs(540), execute(&store, &op)).await;
        if matches!(
            (&op.request, &result),
            (Action::BackupOperation { .. }, Ok(Ok(())))
        ) {
            return;
        }
        let diagnostics = if matches!(&op.request, Action::WebsiteOperation { .. })
            && !matches!(&result, Ok(Ok(())))
        {
            let mut value = crate::hosting::diagnostics(&store, &op.resource_id).await;
            if let Action::WebsiteOperation { spec } = &op.request
                && spec.command != "deploy"
            {
                value["failed_step"] = json!(if spec.command == "wordpress" {
                    spec.wordpress_command.as_deref().unwrap_or("wordpress")
                } else {
                    &spec.command
                });
            }
            Some(value)
        } else {
            None
        };
        let mut journal = store.journal.lock().await;
        if matches!(&op.request,Action::WebsiteOperation {spec} if ["deploy","configure"].contains(&spec.command.as_str()))
            && matches!(&result, Ok(Ok(())))
        {
            for previous in journal
                .operations
                .values_mut()
                .filter(|r| r.resource_id == op.resource_id && r.id != op.id)
            {
                previous.manual_intervention = false;
            }
        }
        if matches!(&result, Ok(Ok(())))
            && let Action::DatabaseOperation { spec } = &op.request
            && spec.recovery_of.is_some()
            && let Some(previous) = spec
                .recovery_of
                .as_ref()
                .and_then(|id| journal.operations.get_mut(id))
        {
            previous.manual_intervention = false;
        }
        let unfinished_website_restore = matches!(&op.request, Action::WebsiteOperation { spec } if spec.restore.is_some())
            && (journal.backup_recovery.contains_key(&op.id)
                || journal
                    .websites
                    .get(&op.resource_id)
                    .is_some_and(|site| site.restore_pending));
        if let Some(receipt) = journal.operations.get_mut(&op.id) {
            if let Some(diagnostics) = diagnostics {
                receipt.result = Some(diagnostics);
            }
            match result {
                Ok(Ok(())) => {
                    receipt.status = "Succeeded".into();
                    receipt.progress = 100;
                    tracing::info!(
                        component = "syscraft-agent",
                        operation_id = %op.id,
                        resource_id = %op.resource_id,
                        server_id = %op.project_id,
                        status = "Succeeded",
                        "agent operation completed"
                    );
                }
                Ok(Err(e)) => {
                    receipt.status = "Failed".into();
                    let code_str = receipt_error_code(&e);
                    receipt.code = Some(code_str.into());
                    tracing::warn!(
                        component = "syscraft-agent",
                        operation_id = %op.id,
                        resource_id = %op.resource_id,
                        server_id = %op.project_id,
                        status = "Failed",
                        error_code = %code_str,
                        "agent operation failed"
                    );
                    receipt.manual_intervention = matches!(
                        &op.request,
                        Action::DatabaseOperation { .. } | Action::SecurityOperation { .. }
                    ) || matches!(&op.request, Action::BackupOperation { spec } if !matches!(spec.request, crate::backup::coordinator::Request::VerifyFiles { .. }))
                        || unfinished_website_restore
                        || receipt.docker_id.is_some()
                        || matches!(e, ApiError::DockerUnavailable | ApiError::Internal);
                }
                Err(_) => {
                    receipt.status = "Interrupted".into();
                    receipt.code = Some("operation_timeout".into());
                    receipt.manual_intervention = true;
                }
            }
        }
        if matches!(&op.request,Action::DatabaseOperation{spec} if spec.recovery_of.is_some())
            && let Some(receipt) = journal.operations.get_mut(&op.id)
        {
            receipt.manual_intervention = false;
        }
        let cleared_security_recovery = if journal
            .operations
            .get(&op.id)
            .is_some_and(|receipt| receipt.status == "Succeeded")
        {
            if let Action::SecurityOperation { spec } = &op.request
                && let crate::security::management::Command::Recover { recovery_of, .. } =
                    &spec.request
                && let Some(previous) = journal.operations.get_mut(recovery_of)
            {
                previous.manual_intervention = false;
                Some(recovery_of.clone())
            } else {
                None
            }
        } else {
            None
        };
        let completed_rotation = if matches!(&op.request,Action::SecurityOperation {spec} if matches!(&spec.request,crate::security::management::Command::RotateKey{..}))
            && journal
                .operations
                .get(&op.id)
                .is_some_and(|receipt| receipt.status == "Succeeded")
            && journal.security_key_rotation.get(&op.project_id) == Some(&op.id)
        {
            journal.security_key_rotation.remove(&op.project_id)
        } else {
            None
        };
        journal.compact(500);
        if store.save(&journal).await.is_err() {
            if let Some(previous) =
                cleared_security_recovery.and_then(|id| journal.operations.get_mut(&id))
            {
                previous.manual_intervention = true;
            }
            if let Some(rotation) = completed_rotation {
                journal
                    .security_key_rotation
                    .insert(op.project_id.clone(), rotation);
            }
            if let Some(receipt) = journal.operations.get_mut(&op.id) {
                receipt.status = "Interrupted".into();
                receipt.manual_intervention = true;
            }
            tracing::error!(operation_id=%op.id,"could not persist operation outcome; reconciliation required");
        }
    });
    Ok(receipt)
}

// Recovery only confirms observed postconditions. Uncertain work is never replayed.
async fn reconcile(
    store: &Store,
    op: &Operation,
    mut receipt: Receipt,
) -> Result<Receipt, ApiError> {
    let interrupted_backup = match &op.request {
        Action::BackupOperation { spec } => Some(Some(spec.clone())),
        Action::WebsiteOperation { spec } if spec.restore.is_some() => Some(None),
        _ => None,
    };
    if let Some(backup) = interrupted_backup {
        let mut active = receipt.clone();
        active.status = "Running".into();
        active.manual_intervention = false;
        {
            let mut journal = store.journal.lock().await;
            if let Some(recovery) = journal.backup_recovery.get_mut(&op.id)
                && recovery.report_reconciliation
            {
                // Return the completed recovery attempt to the queue first.
                // A later, explicitly requeued reconciliation can try again.
                recovery.report_reconciliation = false;
                store.save(&journal).await?;
                return Ok(receipt);
            }
            if journal
                .operations
                .values()
                .any(|operation| operation.status == "Running")
            {
                return Ok(receipt);
            }
            journal.operations.insert(op.id.clone(), active.clone());
            if let Err(error) = store.save(&journal).await {
                journal.operations.insert(op.id.clone(), receipt);
                return Err(error);
            }
        }
        let (store, op) = (store.clone(), op.clone());
        tokio::spawn(async move {
            let recovered = tokio::time::timeout(std::time::Duration::from_secs(120), async {
                if let Some(spec) = backup {
                    if let Some(result) =
                        crate::backup::coordinator::recover_retention(&store, &op, &spec).await?
                    {
                        return Ok((false, Some(result)));
                    }
                    if let Some(result) = Box::pin(crate::backup::adapters::recover_maria_exchange(
                        &store, &op, &spec,
                    ))
                    .await?
                    {
                        return Ok((false, Some(result)));
                    }
                    if let Some(result) = Box::pin(
                        crate::backup::adapters::recover_postgres_exchange(&store, &op, &spec),
                    )
                    .await?
                    {
                        return Ok((false, Some(result)));
                    }
                    if let Some(result) =
                        crate::backup::adapters::recover_volume_exchange(&store, &op, &spec).await?
                    {
                        return Ok((false, Some(result)));
                    }
                    Box::pin(crate::backup::adapters::recover_interrupted(
                        &store, &op, &spec,
                    ))
                    .await
                    .map(|cleaned| (cleaned, None))
                } else {
                    crate::backup::adapters::cleanup_wordpress_restore(&store, &op)
                        .await
                        .map(|cleaned| (cleaned, None))
                }
            })
            .await;
            match recovered {
                Ok(Ok((_, Some(result)))) => {
                    receipt.status = "Succeeded".into();
                    receipt.progress = 100;
                    receipt.manual_intervention = false;
                    receipt.code = None;
                    receipt.result = Some(result);
                }
                Ok(Ok((true, None))) => {
                    if receipt.status != "Failed" || receipt.code.is_none() {
                        receipt.code = Some("backup_interrupted_cleaned".into());
                    }
                    receipt.status = "Failed".into();
                    receipt.manual_intervention = false;
                }
                Ok(Ok((false, None))) => {}
                Ok(Err(error)) => {
                    tracing::warn!(operation_id=%op.id, %error, "backup recovery could not confirm cleanup");
                }
                Err(_) => tracing::warn!(operation_id=%op.id, "backup recovery timed out"),
            }
            let mut journal = store.journal.lock().await;
            let completed_exchange = if receipt.status == "Succeeded" {
                journal.backup_recovery.remove(&op.id)
            } else {
                None
            };
            if receipt.manual_intervention {
                journal
                    .backup_recovery
                    .entry(op.id.clone())
                    .or_default()
                    .report_reconciliation = true;
            }
            journal.operations.insert(op.id.clone(), receipt);
            if let Err(error) = store.save(&journal).await {
                if let Some(checkpoint) = completed_exchange {
                    journal.backup_recovery.insert(op.id.clone(), checkpoint);
                }
                if let Some(receipt) = journal.operations.get_mut(&op.id) {
                    receipt.status = "Interrupted".into();
                    receipt.manual_intervention = true;
                }
                tracing::error!(operation_id=%op.id, %error, "could not persist backup recovery outcome");
            }
        });
        return Ok(active);
    }
    if let Action::ProxyOperation { spec } = &op.request
        && spec.command == "migrate"
    {
        {
            let mut journal = store.journal.lock().await;
            if !journal
                .security_proxy_rollback
                .contains_key(&spec.server_id)
                || journal
                    .operations
                    .values()
                    .any(|operation| operation.status == "Running")
            {
                return Ok(receipt);
            }
            let mut recovery = receipt.clone();
            recovery.status = "Running".into();
            journal.operations.insert(op.id.clone(), recovery);
            store.save(&journal).await?;
        }
        let restored = crate::security::enforcement::restore_proxy(store, &spec.server_id)
            .await
            .is_ok();
        receipt.status = "Failed".into();
        receipt.code = Some(
            if restored {
                "proxy_migration_rolled_back"
            } else {
                "manual_inspection_required"
            }
            .into(),
        );
        receipt.manual_intervention = !restored;
        let mut journal = store.journal.lock().await;
        journal.operations.insert(op.id.clone(), receipt.clone());
        store.save(&journal).await?;
        return Ok(receipt);
    }
    if matches!(
        op.request,
        Action::WebsiteOperation { .. }
            | Action::SecurityOperation { .. }
            | Action::ProxyOperation { .. }
            | Action::DatabaseOperation { .. }
            | Action::BackupOperation { .. }
    ) {
        return Ok(receipt);
    }
    let docker = crate::docker::connect()?;
    let owned = store
        .journal
        .lock()
        .await
        .resources
        .get(&op.resource_id)
        .cloned();
    let confirmed = if let Some(owned) = owned {
        if owned.project_id != op.project_id || owned.server_identity != store.identity {
            return Err(ApiError::Forbidden);
        }
        match verify(&docker, &owned, store).await {
            Ok(actual) => match &op.request {
                Action::ContainerCreate { .. } | Action::ContainerStart => {
                    actual["State"]["Running"] == true
                }
                Action::ContainerStop => actual["State"]["Running"] == false,
                Action::ContainerResources { limits } => {
                    actual["HostConfig"]["NanoCpus"].as_i64() == Some(limits.nano_cpus)
                        && actual["HostConfig"]["Memory"].as_i64() == Some(limits.memory_bytes)
                }
                Action::VolumeCreate { .. }
                | Action::NetworkCreate { .. }
                | Action::ImagePull { .. } => true,
                Action::NetworkConnect {
                    container_resource_id,
                }
                | Action::NetworkDisconnect {
                    container_resource_id,
                } => {
                    let container = own(store, container_resource_id, "container").await?;
                    let container_actual = verify(&docker, &container, store).await?;
                    let attached = attached_to(
                        &container_actual,
                        &owned.docker_id,
                        actual["Name"].as_str().unwrap_or_default(),
                    );
                    attached == matches!(op.request, Action::NetworkConnect { .. })
                }
                _ => false,
            },
            Err(ApiError::NotFound) => matches!(
                op.request,
                Action::ContainerDelete
                    | Action::VolumeDelete
                    | Action::NetworkDelete
                    | Action::ImageDelete
            ),
            Err(e) => return Err(e),
        }
    } else {
        false
    };
    if confirmed {
        receipt.status = "Succeeded".into();
        receipt.progress = 100;
        receipt.code = None;
        receipt.manual_intervention = false;
    } else {
        receipt.code = Some("manual_inspection_required".into());
        receipt.manual_intervention = true;
    }
    let mut journal = store.journal.lock().await;
    journal.record_operation(receipt.clone());
    store.save(&journal).await?;
    Ok(receipt)
}

fn receipt_error_code(error: &ApiError) -> &'static str {
    match error {
        ApiError::Backup(err) => err.code(),
        ApiError::Database(err) => err.code(),
        ApiError::Forbidden => "forbidden",
        ApiError::Validation => "validation_error",
        ApiError::Conflict => "conflict",
        ApiError::NotFound => "not_found",
        ApiError::Unauthorized => "unauthorized",
        ApiError::InfrastructureUnavailable => "infrastructure_unavailable",
        ApiError::UnsupportedOperation => "unsupported_operation",
        ApiError::AgentUnavailable => "agent_unavailable",
        ApiError::Timeout => "request_timeout",
        ApiError::Internal => "internal_error",
        ApiError::MethodNotAllowed => "method_not_allowed",
        ApiError::DockerUnavailable => "docker_unavailable",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn receipt_error_codes_preserve_wire_semantics() {
        assert_eq!(receipt_error_code(&ApiError::Conflict), "conflict");
        assert_eq!(receipt_error_code(&ApiError::Internal), "internal_error");
        assert_eq!(receipt_error_code(&ApiError::Timeout), "request_timeout");
        assert_eq!(
            receipt_error_code(&ApiError::InfrastructureUnavailable),
            "infrastructure_unavailable"
        );
        assert_eq!(
            receipt_error_code(&ApiError::UnsupportedOperation),
            "unsupported_operation"
        );
        assert_eq!(
            receipt_error_code(&ApiError::DockerUnavailable),
            "docker_unavailable"
        );
    }
    #[test]
    fn safe_request_construction() {
        let config:ContainerConfig=serde_json::from_value(json!({"name":"test","image":"nginx","command":[],"environment":{"PASSWORD":"private"},"ports":[],"mounts":[],"networks":[],"restart_policy":"no","limits":{"nano_cpus":1000000000,"memory_bytes":134217728},"healthcheck":[],"labels":{}})).unwrap();
        let body = container_body(
            &config,
            "sha256:fixed",
            BTreeMap::new(),
            vec![],
            BTreeMap::new(),
        );
        assert_eq!(body["HostConfig"]["Privileged"], false);
        assert_eq!(body["HostConfig"]["CapDrop"], json!(["ALL"]));
        assert_eq!(body["Image"], "sha256:fixed");
        assert!(body["HostConfig"]["Binds"].is_null());
        let parsed = serde_json::from_value::<bollard::models::ContainerCreateBody>(body);
        assert!(parsed.is_ok(), "{parsed:?}");
    }
    #[test]
    fn registry_credentials_are_bound_to_their_registry() {
        assert!(registry_matches(
            "registry.example/team/app:1",
            "https://registry.example"
        ));
        assert!(registry_matches(
            "busybox:1.37",
            "https://index.docker.io/v1/"
        ));
        assert!(!registry_matches(
            "attacker.example/app:1",
            "registry.example"
        ));
        assert!(!registry_matches(
            "registry.example/app:1",
            "http://registry.example"
        ));
        assert!(!registry_matches("registry.example/app:1", ""));
    }
    #[test]
    fn detects_configured_attachments_even_without_running_endpoints() {
        let stopped = json!({"State":{"Running":false},"NetworkSettings":{"Networks":{"app-network":{"NetworkID":"network-id"}}}});
        assert!(attached_to(&stopped, "network-id", "app-network"));
        assert!(!attached_to(&stopped, "other-id", "other-network"));
    }
}
