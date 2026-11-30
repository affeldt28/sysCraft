use super::policy::{Configuration, PLUGIN_MODULE, PLUGIN_VERSION, Policy};
use crate::{
    docker::connect,
    error::ApiError,
    hosting::{component, config, exec, label_name, resource, start},
    mutations::{own, verify},
    operations::*,
};
use bollard::{Docker, query_parameters::*};
use serde_json::{Value, json};
use std::collections::BTreeMap;
const DIRECTORY: &str = "/etc/traefik/dynamic";
const ACQUISITION_FILES: [&str; 4] = [
    "/etc/crowdsec/acquis.d/syscraft-traefik.yaml",
    "/etc/crowdsec/acquis.d/syscraft-appsec.yaml",
    "/etc/crowdsec/parsers/s02-enrich/00-syscraft-client-ip.yaml",
    "/etc/crowdsec/parsers/s02-enrich/zz-syscraft-detection-allowlist.yaml",
];
async fn snapshot_file(docker: &Docker, id: &str, path: &str) -> Result<Option<String>, ApiError> {
    let (directory, name) = path.rsplit_once('/').ok_or(ApiError::Validation)?;
    let listing = exec(
        docker,
        id,
        vec!["/bin/ls".into(), "-1".into(), "--".into(), directory.into()],
        vec![],
        None,
    )
    .await?;
    if !listing.lines().any(|entry| entry == name) {
        return Ok(None);
    }
    // A read failure must abort before mutation, rather than becoming a missing-file snapshot.
    exec(
        docker,
        id,
        vec!["/bin/cat".into(), "--".into(), path.into()],
        vec![],
        None,
    )
    .await
    .map(Some)
}
async fn restore_acquisition(store: &Store, server: &str) -> Result<(), ApiError> {
    let docker = connect()?;
    let engine = own(store, &component(server, "security"), "container").await?;
    verify(&docker, &engine, store).await?;
    let files = store
        .journal
        .lock()
        .await
        .security_acquisition_rollback
        .get(server)
        .cloned()
        .ok_or(ApiError::Conflict)?;
    for (path, content) in files {
        if !ACQUISITION_FILES.contains(&path.as_str()) {
            return Err(ApiError::Forbidden);
        }
        if let Some(content) = content {
            let (directory, name) = path.rsplit_once('/').ok_or(ApiError::Validation)?;
            private_upload(
                &docker,
                &engine.docker_id,
                directory,
                name,
                content.as_bytes(),
            )
            .await?;
        } else {
            exec(
                &docker,
                &engine.docker_id,
                vec!["/bin/rm".into(), "-f".into(), "--".into(), path],
                vec![],
                None,
            )
            .await?;
        }
    }
    exec(
        &docker,
        &engine.docker_id,
        vec!["/usr/local/bin/crowdsec".into(), "-t".into()],
        vec![],
        None,
    )
    .await?;
    docker
        .restart_container(
            &engine.docker_id,
            Some(RestartContainerOptions {
                t: Some(30),
                ..Default::default()
            }),
        )
        .await
        .map_err(crate::docker::docker_error)?;
    for _ in 0..30 {
        if super::management::cli(store, server, vec!["lapi".into(), "status".into()])
            .await
            .is_ok()
        {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    Err(ApiError::Conflict)
}
pub(super) async fn private_upload(
    docker: &Docker,
    id: &str,
    path: &str,
    name: &str,
    bytes: &[u8],
) -> Result<(), ApiError> {
    let mut archive = tar::Builder::new(Vec::new());
    let mut h = tar::Header::new_gnu();
    h.set_size(bytes.len() as u64);
    h.set_mode(0o600);
    h.set_uid(0);
    h.set_gid(0);
    h.set_cksum();
    archive
        .append_data(&mut h, name, bytes)
        .map_err(|_| ApiError::Internal)?;
    docker
        .upload_to_container(
            id,
            Some(UploadToContainerOptions {
                path: path.into(),
                ..Default::default()
            }),
            bollard::body_full(archive.into_inner().map_err(|_| ApiError::Internal)?.into()),
        )
        .await
        .map_err(crate::docker::docker_error)
}
fn port(actual: &Value, key: &str) -> Result<u16, ApiError> {
    actual["HostConfig"]["PortBindings"][key][0]["HostPort"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or(ApiError::Conflict)
}
pub(crate) async fn replace_proxy(
    store: &Store,
    op: &Operation,
    server: &str,
    policy: Option<&Policy>,
    migration: Option<&crate::proxy::Settings>,
) -> Result<Owned, ApiError> {
    let docker = connect()?;
    let old = own(store, &component(server, "proxy"), "container").await?;
    let actual = verify(&docker, &old, store).await?;
    if store
        .journal
        .lock()
        .await
        .security_proxy_rollback
        .contains_key(server)
        || actual["State"]["Running"] != true
    {
        return Err(ApiError::Conflict);
    }
    let bindings = actual["HostConfig"]["PortBindings"]
        .as_object()
        .ok_or(ApiError::Conflict)?;
    if bindings.len() != 2
        || bindings.values().any(|v| {
            v.as_array().is_none_or(|rows| {
                rows.len() != 1
                    || rows[0]["HostIp"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && s != "0.0.0.0")
            })
        })
    {
        return Err(ApiError::Conflict);
    }
    if actual["Mounts"].as_array().is_none_or(|mounts| {
        mounts.iter().any(|mount| {
            mount["Type"] != "volume"
                || ![DIRECTORY, "/var/lib/traefik", "/var/log/syscraft"]
                    .contains(&mount["Destination"].as_str().unwrap_or_default())
        })
    }) {
        return Err(ApiError::Conflict);
    }
    let attachments = {
        let j = store.journal.lock().await;
        actual["NetworkSettings"]["Networks"]
            .as_object()
            .ok_or(ApiError::Conflict)?
            .values()
            .map(|network| {
                let id = network["NetworkID"].as_str().ok_or(ApiError::Conflict)?;
                let owned = j
                    .resources
                    .values()
                    .find(|r| r.kind == "network" && r.docker_id == id)
                    .cloned()
                    .ok_or(ApiError::Forbidden)?;
                if owned.project_id != server
                    && !j
                        .websites
                        .get(&owned.project_id)
                        .is_some_and(|s| s.server_id == server && !s.deleted)
                {
                    return Err(ApiError::Forbidden);
                }
                Ok(owned)
            })
            .collect::<Result<Vec<_>, ApiError>>()?
    };
    for network in &attachments {
        verify(&docker, network, store).await?;
    }
    let settings = crate::proxy::Settings {
        http_port: port(&actual, "8080/tcp")?,
        https_port: port(&actual, "8443/tcp")?,
        access_logs: true,
        acme: None,
    };
    if let Some(requested) = migration
        && (requested.http_port != settings.http_port
            || requested.https_port != settings.https_port)
    {
        return Err(ApiError::Conflict);
    }
    let mut mounts = vec![];
    for (role, target, read_only) in [
        ("routes", DIRECTORY, false),
        ("certificates", "/var/lib/traefik", false),
        ("security-logs", "/var/log/syscraft", false),
    ] {
        let existing = actual["Mounts"]
            .as_array()
            .and_then(|mounts| mounts.iter().find(|mount| mount["Destination"] == target));
        if role == "security-logs" && policy.is_none() && existing.is_none() {
            continue;
        }
        let volume = resource(
            store,
            op,
            server,
            role,
            Action::VolumeCreate {
                name: label_name(server, role),
            },
        )
        .await?;
        if let Some(existing) = existing {
            let volume_actual = verify(&docker, &volume, store).await?;
            if existing["Name"] != volume_actual["Name"] || existing["RW"] != !read_only {
                return Err(ApiError::Conflict);
            }
        }
        mounts.push(Mount {
            resource_id: volume.resource_id,
            destination: target.into(),
            read_only,
        });
    }
    let base = own(store, &component(server, "base"), "network").await?;
    let mut networks = vec![base.resource_id];
    if policy.is_some() {
        networks.push(
            own(store, &component(server, "security-network"), "network")
                .await?
                .resource_id,
        );
    }
    let mut c = config(
        label_name(server, "proxy"),
        crate::proxy::IMAGE.into(),
        BTreeMap::new(),
        mounts,
        networks,
        256,
        1.0,
    );
    c.environment = actual["Config"]["Env"]
        .as_array()
        .ok_or(ApiError::Conflict)?
        .iter()
        .map(|value| {
            value
                .as_str()
                .and_then(|value| value.split_once('='))
                .map(|(name, value)| (name.to_owned(), value.to_owned()))
                .ok_or(ApiError::Conflict)
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    c.command = actual["Config"]["Cmd"]
        .as_array()
        .ok_or(ApiError::Conflict)?
        .iter()
        .map(|s| s.as_str().map(str::to_owned).ok_or(ApiError::Conflict))
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(requested) = migration {
        crate::proxy::migration_arguments(&mut c.command, requested)?;
    } else {
        if !c
            .command
            .iter()
            .any(|s| s == "--entrypoints.traefik.address=127.0.0.1:9000")
        {
            return Err(ApiError::Conflict);
        }
        c.command.retain(|s| {
            !s.starts_with("--experimental.plugins.syscraftcrowdsec.")
                && !s.starts_with("--accesslog")
                && ![
                    "--entrypoints.web.forwardedheaders.",
                    "--entrypoints.websecure.forwardedheaders.",
                ]
                .iter()
                .any(|prefix| s.starts_with(prefix))
        });
        c.command
            .extend(["--accesslog=true".into(), "--accesslog.format=json".into()]);
    }
    for network in attachments.iter().filter(|n| n.project_id == server) {
        if !c.networks.contains(&network.resource_id) {
            c.networks.push(network.resource_id.clone());
        }
    }
    if let (Some(memory_bytes), Some(nano_cpus)) = (
        actual["HostConfig"]["Memory"].as_i64(),
        actual["HostConfig"]["NanoCpus"].as_i64(),
    ) && memory_bytes > 0
        && nano_cpus > 0
    {
        c.limits = Limits {
            memory_bytes,
            nano_cpus,
        };
    }
    if let Some(restart) = actual["HostConfig"]["RestartPolicy"]["Name"].as_str()
        && ["no", "always", "unless-stopped", "on-failure"].contains(&restart)
    {
        c.restart_policy = restart.to_owned();
    }
    if let Some(policy) = policy {
        c.command.extend([
            format!("--experimental.plugins.syscraftcrowdsec.modulename={PLUGIN_MODULE}"),
            format!("--experimental.plugins.syscraftcrowdsec.version={PLUGIN_VERSION}"),
            "--accesslog.filepath=/var/log/syscraft/access.json".into(),
            "--accesslog.fields.headers.defaultmode=drop".into(),
            "--accesslog.fields.headers.names.User-Agent=keep".into(),
            "--accesslog.fields.queryparameters.defaultmode=drop".into(),
            "--accesslog.fields.names.ClientUsername=drop".into(),
        ]);
        for entry in ["web", "websecure"] {
            if !policy.trusted_proxy_networks.is_empty() {
                c.command.push(format!(
                    "--entrypoints.{entry}.forwardedheaders.trustedips={}",
                    policy.trusted_proxy_networks.join(",")
                ));
            }
        }
    }
    c.ports = vec![
        Port {
            host: settings.http_port,
            container: 8080,
            protocol: "tcp".into(),
        },
        Port {
            host: settings.https_port,
            container: 8443,
            protocol: "tcp".into(),
        },
    ];
    {
        let mut j = store.journal.lock().await;
        j.security_proxy_rollback.insert(server.into(), old.clone());
        store.save(&j).await?;
    }
    docker
        .stop_container(
            &old.docker_id,
            Some(StopContainerOptions {
                t: Some(30),
                ..Default::default()
            }),
        )
        .await
        .map_err(crate::docker::docker_error)?;
    docker
        .rename_container(
            &old.docker_id,
            RenameContainerOptions {
                name: format!("{}-rollback-{}", label_name(server, "proxy"), op.id),
            },
        )
        .await
        .map_err(crate::docker::docker_error)?;
    {
        let mut j = store.journal.lock().await;
        j.resources.remove(&old.resource_id);
        store.save(&j).await?;
    }
    let new = resource(
        store,
        op,
        server,
        "proxy",
        Action::ContainerCreate {
            config: Box::new(c),
        },
    )
    .await?;
    for network in attachments.iter().filter(|n| n.project_id != server) {
        crate::hosting::attach_shared(&docker, store, network, &new).await?;
    }
    start(&docker, store, &new).await?;
    Ok(new)
}
pub(crate) async fn restore_proxy(store: &Store, server: &str) -> Result<(), ApiError> {
    let docker = connect()?;
    let old = store
        .journal
        .lock()
        .await
        .security_proxy_rollback
        .get(server)
        .cloned()
        .ok_or(ApiError::Conflict)?;
    let old_actual = verify(&docker, &old, store).await?;
    let current = store
        .journal
        .lock()
        .await
        .resources
        .get(&old.resource_id)
        .cloned();
    if let Some(current) = current
        && current.docker_id != old.docker_id
    {
        verify(&docker, &current, store).await?;
        docker
            .remove_container(
                &current.docker_id,
                Some(RemoveContainerOptions {
                    force: true,
                    v: false,
                    ..Default::default()
                }),
            )
            .await
            .map_err(crate::docker::docker_error)?;
    }
    if old_actual["Name"].as_str() != Some(format!("/{}", label_name(server, "proxy")).as_str()) {
        docker
            .rename_container(
                &old.docker_id,
                RenameContainerOptions {
                    name: label_name(server, "proxy"),
                },
            )
            .await
            .map_err(crate::docker::docker_error)?;
    }
    {
        let mut j = store.journal.lock().await;
        j.resources.insert(old.resource_id.clone(), old.clone());
        store.save(&j).await?;
    }
    start(&docker, store, &old).await?;
    let mut j = store.journal.lock().await;
    j.security_proxy_rollback.remove(server);
    store.save(&j).await
}
pub async fn configure(
    store: &Store,
    op: &Operation,
    configuration: Configuration,
    key: &str,
) -> Result<(), ApiError> {
    let server = &op.project_id;
    let docker = connect()?;
    let old_configuration = store
        .journal
        .lock()
        .await
        .security_configuration
        .get(server)
        .cloned();
    if old_configuration.as_ref().map_or(0, |c| c.revision) + 1 != configuration.revision {
        return Err(ApiError::Conflict);
    }
    let old_proxy = own(store, &component(server, "proxy"), "container").await?;
    let sites = store
        .journal
        .lock()
        .await
        .websites
        .iter()
        .filter(|(_, site)| site.server_id == *server && !site.deleted && !site.restore_pending)
        .map(|(id, site)| (id.clone(), site.hostnames.clone()))
        .collect::<Vec<_>>();
    if sites.len() > 1000 {
        return Err(ApiError::Conflict);
    }
    let engine = own(store, &component(server, "security"), "container").await?;
    verify(&docker, &engine, store).await?;
    let mut acquisition_files = BTreeMap::new();
    for path in ACQUISITION_FILES {
        acquisition_files.insert(
            path.to_owned(),
            snapshot_file(&docker, &engine.docker_id, path).await?,
        );
    }
    let mut files = BTreeMap::new();
    for name in std::iter::once("syscraft-security.yaml".to_owned())
        .chain(sites.iter().map(|(id, _)| format!("site-{id}.yaml")))
    {
        let content = snapshot_file(
            &docker,
            &old_proxy.docker_id,
            &format!("{DIRECTORY}/{name}"),
        )
        .await?;
        files.insert(name, content);
    }
    let snapshot_bytes: usize = files
        .values()
        .chain(acquisition_files.values())
        .filter_map(|v| v.as_ref())
        .map(String::len)
        .sum();
    if snapshot_bytes > 4 * 1024 * 1024 {
        return Err(ApiError::Conflict);
    }
    if old_configuration.is_none()
        && files
            .get("syscraft-security.yaml")
            .is_some_and(Option::is_some)
    {
        return Err(ApiError::Conflict);
    }
    {
        let mut j = store.journal.lock().await;
        j.security_configuration_previous
            .insert(server.clone(), old_configuration.clone());
        j.security_file_rollback
            .insert(server.clone(), files.clone());
        j.security_acquisition_rollback
            .insert(server.clone(), acquisition_files);
        store.save(&j).await?;
    }
    let result = async {
        crate::backup::coordinator::stage(store, op, "acquisition_configuring", 20).await?;
        acquisition(store, server, &configuration.policy).await?;
        crate::backup::coordinator::stage(store, op, "acquisition_ready", 35).await?;
        let proxy = replace_proxy(store, op, server, Some(&configuration.policy), None).await?;
        crate::backup::coordinator::stage(store, op, "proxy_replaced", 55).await?;
        private_upload(
            &docker,
            &proxy.docker_id,
            "/var/lib/traefik",
            "syscraft-bouncer.key",
            key.as_bytes(),
        )
        .await?;
        let middleware = configuration.policy.middleware(server)?;
        let bytes = serde_json::to_vec(&middleware).map_err(|_| ApiError::Internal)?;
        private_upload(
            &docker,
            &proxy.docker_id,
            DIRECTORY,
            "syscraft-security.pending",
            &bytes,
        )
        .await?;
        exec(
            &docker,
            &proxy.docker_id,
            vec![
                "mv".into(),
                "-f".into(),
                format!("{DIRECTORY}/syscraft-security.pending"),
                format!("{DIRECTORY}/syscraft-security.yaml"),
            ],
            vec![],
            None,
        )
        .await?;
        {
            let mut j = store.journal.lock().await;
            j.security_configuration
                .insert(server.clone(), configuration.clone());
            store.save(&j).await?;
        }
        for _ in 0..60 {
            if crate::proxy::api(&docker, &proxy, "/api/rawdata")
                .await
                .is_ok_and(|raw| {
                    raw["middlewares"]["syscraft-security@file"]["status"] == "enabled"
                })
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        crate::backup::coordinator::stage(store, op, "middleware_inspecting", 70).await?;
        let raw = crate::proxy::api(&docker, &proxy, "/api/rawdata").await?;
        if raw["middlewares"]["syscraft-security@file"]["status"] != "enabled" {
            return Err(ApiError::Conflict);
        }
        let sites = store
            .journal
            .lock()
            .await
            .websites
            .iter()
            .filter(|(_, s)| s.server_id == *server && !s.deleted && !s.restore_pending)
            .map(|(id, s)| (id.clone(), s.hostnames.clone()))
            .collect::<Vec<_>>();
        for (id, hosts) in sites {
            crate::proxy::apply_website(store, server, &id, &hosts).await?;
        }
        Ok::<_, ApiError>(())
    }
    .await;
    if let Err(error) = result {
        recover(store, server)
            .await
            .map_err(|_| ApiError::Internal)?;
        return Err(error);
    }
    let old = store
        .journal
        .lock()
        .await
        .security_proxy_rollback
        .get(server)
        .cloned()
        .ok_or(ApiError::Internal)?;
    verify(&docker, &old, store).await?;
    docker
        .remove_container(
            &old.docker_id,
            Some(RemoveContainerOptions {
                force: false,
                v: false,
                ..Default::default()
            }),
        )
        .await
        .map_err(crate::docker::docker_error)?;
    let mut j = store.journal.lock().await;
    j.security_proxy_rollback.remove(server);
    j.security_configuration_previous.remove(server);
    j.security_file_rollback.remove(server);
    j.security_acquisition_rollback.remove(server);
    store.save(&j).await
}

async fn acquisition(store: &Store, server: &str, policy: &Policy) -> Result<(), ApiError> {
    let docker = connect()?;
    let engine = own(store, &component(server, "security"), "container").await?;
    let actual = verify(&docker, &engine, store).await?;
    if !actual["Mounts"].as_array().is_some_and(|m| {
        m.iter()
            .any(|m| m["Destination"] == "/var/log/syscraft" && m["RW"] == false)
    }) {
        return Err(ApiError::Conflict);
    }
    if policy.appsec == "blocking" {
        for collection in [
            "crowdsecurity/appsec-virtual-patching",
            "crowdsecurity/appsec-generic-rules",
        ] {
            super::management::cli(
                store,
                server,
                vec!["collections".into(), "install".into(), collection.into()],
            )
            .await?;
        }
    }
    exec(
        &docker,
        &engine.docker_id,
        vec![
            "/bin/mkdir".into(),
            "-p".into(),
            "/etc/crowdsec/acquis.d".into(),
        ],
        vec![],
        None,
    )
    .await?;
    let source = json!({"source":"file","filenames":["/var/log/syscraft/*.json"],"labels":{"type":"traefik"}});
    private_upload(
        &docker,
        &engine.docker_id,
        "/etc/crowdsec/acquis.d",
        "syscraft-traefik.yaml",
        &serde_json::to_vec(&source).map_err(|_| ApiError::Internal)?,
    )
    .await?;
    if policy.appsec == "blocking" {
        let source = json!({"source":"appsec","listen_addr":"0.0.0.0:7422","appsec_configs":["crowdsecurity/appsec-default"],"labels":{"type":"appsec"}});
        private_upload(
            &docker,
            &engine.docker_id,
            "/etc/crowdsec/acquis.d",
            "syscraft-appsec.yaml",
            &serde_json::to_vec(&source).map_err(|_| ApiError::Internal)?,
        )
        .await?;
    } else {
        exec(
            &docker,
            &engine.docker_id,
            vec![
                "rm".into(),
                "-f".into(),
                "--".into(),
                "/etc/crowdsec/acquis.d/syscraft-appsec.yaml".into(),
            ],
            vec![],
            None,
        )
        .await?;
    }
    exec(
        &docker,
        &engine.docker_id,
        vec![
            "mkdir".into(),
            "-p".into(),
            "/etc/crowdsec/parsers/s02-enrich".into(),
        ],
        vec![],
        None,
    )
    .await?;
    if policy.trusted_proxy_networks.is_empty() {
        exec(
            &docker,
            &engine.docker_id,
            vec![
                "rm".into(),
                "-f".into(),
                "--".into(),
                "/etc/crowdsec/parsers/s02-enrich/00-syscraft-client-ip.yaml".into(),
            ],
            vec![],
            None,
        )
        .await?;
    } else {
        let trusted = policy
            .trusted_proxy_networks
            .iter()
            .map(|net| format!("IpInRange(#, '{}')", net))
            .collect::<Vec<_>>()
            .join(" || ");
        let expression = format!(
            "let hops = filter(map(Split(evt.Unmarshaled.traefik.ClientHost, ','), {{TrimSpace(#)}}), {{# != '' && IsIP(#)}}); let candidates = filter(hops, {{!({trusted})}}); len(candidates) > 0 ? candidates[-1] : (evt.Unmarshaled.traefik.ClientAddr startsWith '[' ? Split(Split(evt.Unmarshaled.traefik.ClientAddr, ']')[0], '[')[1] : Split(evt.Unmarshaled.traefik.ClientAddr, ':')[0])"
        );
        let parser = json!({"name":"syscraft/trusted-client-ip","description":"Align trusted forwarded-chain identity with the pinned Traefik bouncer","filter":"evt.Parsed.program startsWith 'traefik' && evt.Unmarshaled.traefik.ClientHost != nil","statics":[{"meta":"source_ip","expression":expression},{"parsed":"remote_addr","expression":"evt.Meta.source_ip"}]});
        private_upload(
            &docker,
            &engine.docker_id,
            "/etc/crowdsec/parsers/s02-enrich",
            "00-syscraft-client-ip.yaml",
            &serde_json::to_vec(&parser).map_err(|_| ApiError::Internal)?,
        )
        .await?;
    }
    let whitelist_path = "/etc/crowdsec/parsers/s02-enrich/zz-syscraft-detection-allowlist.yaml";
    if policy.detection_allowlist.is_empty() {
        exec(
            &docker,
            &engine.docker_id,
            vec!["rm".into(), "-f".into(), "--".into(), whitelist_path.into()],
            vec![],
            None,
        )
        .await?;
    } else {
        let ips = policy
            .detection_allowlist
            .iter()
            .filter(|s| !s.contains('/'))
            .collect::<Vec<_>>();
        let nets = policy
            .detection_allowlist
            .iter()
            .filter(|s| s.contains('/'))
            .collect::<Vec<_>>();
        let parser = json!({"name":"syscraft/detection-allowlist","description":"Explicit HTTP detection exceptions, separate from remediation exclusions","filter":"evt.Meta.service == 'http'","whitelist":{"reason":"SysCraft-managed detection exception","ip":ips,"cidr":nets}});
        private_upload(
            &docker,
            &engine.docker_id,
            "/etc/crowdsec/parsers/s02-enrich",
            "zz-syscraft-detection-allowlist.yaml",
            &serde_json::to_vec(&parser).map_err(|_| ApiError::Internal)?,
        )
        .await?;
    }
    exec(
        &docker,
        &engine.docker_id,
        vec!["/usr/local/bin/crowdsec".into(), "-t".into()],
        vec![],
        None,
    )
    .await?;
    docker
        .restart_container(
            &engine.docker_id,
            Some(RestartContainerOptions {
                t: Some(30),
                ..Default::default()
            }),
        )
        .await
        .map_err(crate::docker::docker_error)?;
    for _ in 0..30 {
        if super::management::cli(store, server, vec!["lapi".into(), "status".into()])
            .await
            .is_ok()
        {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    Err(ApiError::Conflict)
}

pub async fn recover(store: &Store, server: &str) -> Result<(), ApiError> {
    let docker = connect()?;
    let previous = store
        .journal
        .lock()
        .await
        .security_configuration_previous
        .get(server)
        .cloned()
        .ok_or(ApiError::Conflict)?;
    if store
        .journal
        .lock()
        .await
        .security_proxy_rollback
        .contains_key(server)
    {
        restore_proxy(store, server).await?;
    }
    let proxy = own(store, &component(server, "proxy"), "container").await?;
    let files = store
        .journal
        .lock()
        .await
        .security_file_rollback
        .get(server)
        .cloned()
        .ok_or(ApiError::Conflict)?;
    verify(&docker, &proxy, store).await?;
    for (name, content) in &files {
        if name != "syscraft-security.yaml"
            && (!name.starts_with("site-")
                || !name.ends_with(".yaml")
                || uuid::Uuid::parse_str(
                    name.trim_start_matches("site-").trim_end_matches(".yaml"),
                )
                .is_err())
        {
            return Err(ApiError::Forbidden);
        }
        if let Some(content) = content {
            private_upload(
                &docker,
                &proxy.docker_id,
                DIRECTORY,
                name,
                content.as_bytes(),
            )
            .await?;
        } else {
            exec(
                &docker,
                &proxy.docker_id,
                vec![
                    "rm".into(),
                    "-f".into(),
                    "--".into(),
                    format!("{DIRECTORY}/{name}"),
                ],
                vec![],
                None,
            )
            .await?;
        }
    }
    restore_acquisition(store, server).await?;
    // Disk restoration alone does not prove that the file provider accepted the rollback.
    let mut loaded = false;
    for _ in 0..24 {
        if let Ok(actual) = crate::proxy::api(&docker, &proxy, "/api/rawdata").await
            && restored_routes_loaded(&actual, &files)?
        {
            loaded = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    if !loaded {
        return Err(ApiError::Conflict);
    }
    let mut j = store.journal.lock().await;
    if let Some(previous) = previous {
        j.security_configuration.insert(server.into(), previous);
    } else {
        j.security_configuration.remove(server);
    }
    j.security_configuration_previous.remove(server);
    j.security_file_rollback.remove(server);
    j.security_acquisition_rollback.remove(server);
    store.save(&j).await
}

/// Require restored routes/services to be enabled, and removed resources to disappear.
fn restored_routes_loaded(
    actual: &Value,
    files: &BTreeMap<String, Option<String>>,
) -> Result<bool, ApiError> {
    for (name, content) in files {
        if let Some(content) = content {
            let expected: Value = serde_json::from_str(content).map_err(|_| ApiError::Conflict)?;
            if !crate::proxy::effective(actual, &expected) {
                return Ok(false);
            }
            if name == "syscraft-security.yaml" && !security_middleware_loaded(actual, &expected) {
                return Ok(false);
            }
        } else if name == "syscraft-security.yaml" {
            if !security_middleware_loaded(actual, &json!({})) {
                return Ok(false);
            }
        } else {
            let key = format!("{}@file", name.trim_end_matches(".yaml"));
            if ["routers", "services"]
                .iter()
                .any(|kind| !actual[kind][&key].is_null())
            {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn security_middleware_loaded(actual: &Value, expected: &Value) -> bool {
    [
        "syscraft-security",
        "syscraft-headers",
        "syscraft-rate",
        "syscraft-route-allowlist",
    ]
    .iter()
    .all(|key| {
        let observed = &actual["middlewares"][format!("{key}@file")];
        if expected["http"]["middlewares"][key].is_null() {
            observed.is_null()
        } else {
            observed["status"] == "enabled"
        }
    })
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn recovery_requires_loaded_routes_and_removed_middleware() {
        let files = BTreeMap::from([
            ("site-example.yaml".into(), Some(json!({"http":{"routers":{"site-example":{"rule":"Host(`example.test`)","service":"site-example","entryPoints":["web"]}},"services":{"site-example":{"loadBalancer":{"servers":[{"url":"http://backend:8080"}]}}}}}).to_string())),
            ("syscraft-security.yaml".into(), None),
        ]);
        assert!(!restored_routes_loaded(&json!({}), &files).unwrap());
        let expected: Value =
            serde_json::from_str(files["site-example.yaml"].as_ref().unwrap()).unwrap();
        let mut actual = json!({"routers":{},"services":{},"middlewares":{}});
        for kind in ["routers", "services"] {
            for (key, value) in expected["http"][kind].as_object().unwrap() {
                actual[kind][format!("{key}@file")] = value.clone();
                actual[kind][format!("{key}@file")]["status"] = json!("enabled");
            }
        }
        assert!(restored_routes_loaded(&actual, &files).unwrap());
        actual["middlewares"]["syscraft-security@file"] = json!({"status":"enabled"});
        assert!(!restored_routes_loaded(&actual, &files).unwrap());
        assert!(
            !restored_routes_loaded(
                &actual,
                &BTreeMap::from([("site-example.yaml".into(), None)])
            )
            .unwrap()
        );
        assert!(
            restored_routes_loaded(
                &actual,
                &BTreeMap::from([("site-example.yaml".into(), Some("invalid".into()))])
            )
            .is_err()
        );
    }
}
