use super::{
    BackupError, docker_stream,
    models::{Manifest, Secret},
    repository::{Session, identifier, private_directory, private_file},
};
use crate::{
    databases::{service_user, target},
    error::ApiError,
    hosting::{component, config, resource, start},
    mutations::{own, verify},
    operations::{Action, Mount, Operation, Owned, Store},
};
use bollard::{
    Docker,
    query_parameters::{StartContainerOptions, StopContainerOptions},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};
use syscraft_database::{
    client::Client, credentials::Password, models::Engine, validation::Identifier,
};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DatabaseSource {
    pub instance_id: String,
    pub database_id: String,
    pub admin_password: Secret,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Source {
    Database {
        database: DatabaseSource,
    },
    Website {
        website_id: String,
        database: DatabaseSource,
    },
    Volume {
        volume_id: String,
    },
    Configuration {
        server_id: String,
        bundle: Value,
    },
}
impl std::fmt::Debug for Source {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BackupSource")
            .field("type", &self.kind())
            .field("resource_id", &self.resource_id())
            .finish()
    }
}
impl Source {
    pub fn resource_id(&self) -> &str {
        match self {
            Self::Database { database } => &database.database_id,
            Self::Website { website_id, .. } => website_id,
            Self::Volume { volume_id } => volume_id,
            Self::Configuration { server_id, .. } => server_id,
        }
    }
    pub fn kind(&self) -> &str {
        match self {
            Self::Database { .. } => "database",
            Self::Website { .. } => "website",
            Self::Volume { .. } => "volume",
            Self::Configuration { .. } => "configuration",
        }
    }
    pub fn validate(&self) -> std::result::Result<(), ApiError> {
        identifier(self.resource_id())?;
        if let Self::Database { database } | Self::Website { database, .. } = self {
            identifier(&database.instance_id)?;
            identifier(&database.database_id)?;
            if database.admin_password.0.len() != 64
                || !database
                    .admin_password
                    .0
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit())
            {
                return Err(ApiError::Validation);
            }
        }
        Ok(())
    }
}
struct Helper {
    store: Store,
    docker: Docker,
    owned: Owned,
    operation_id: String,
    active: bool,
}
const NATIVE_VOLUME_READER: &str = "-read-original";
const NATIVE_VOLUME_ROLLBACK_WRITER: &str = "-write-rollback";
const NATIVE_VOLUME_RESTORE_WRITER: &str = "-write-restored";
impl Helper {
    async fn finish(&mut self) -> std::result::Result<(), ApiError> {
        verify(&self.docker, &self.owned, &self.store).await?;
        docker_stream::remove_helper(&self.docker, &self.owned.docker_id).await?;
        self.active = false;
        let mut journal = self.store.journal.lock().await;
        if let Some(state) = journal.backup_recovery.get_mut(&self.operation_id) {
            state
                .helpers
                .retain(|r| r.resource_id != self.owned.resource_id);
        }
        self.store.save(&journal).await?;
        Ok(())
    }
}
impl Drop for Helper {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let store = self.store.clone();
        let docker = self.docker.clone();
        let owned = self.owned.clone();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                if verify(&docker, &owned, &store).await.is_ok() {
                    let _ = docker_stream::remove_helper(&docker, &owned.docker_id).await;
                }
            });
        }
    }
}
async fn helper(
    store: &Store,
    op: &Operation,
    owner: &str,
    image: &str,
    networks: Vec<String>,
    mounts: Vec<Mount>,
) -> std::result::Result<Helper, ApiError> {
    helper_for(store, op, owner, image, networks, mounts, "").await
}

async fn helper_for(
    store: &Store,
    op: &Operation,
    owner: &str,
    image: &str,
    networks: Vec<String>,
    mounts: Vec<Mount>,
    suffix: &str,
) -> std::result::Result<Helper, ApiError> {
    let docker = crate::docker::connect()?;
    let role = format!("backup-{}{suffix}", op.id.replace('-', ""));
    let mut configuration = config(
        format!("syscraft-{role}"),
        image.into(),
        BTreeMap::new(),
        mounts,
        networks,
        256,
        0.5,
    );
    configuration.labels.insert(
        "syscraft.backup-helper".into(),
        if configuration.networks.is_empty() {
            "isolated"
        } else {
            "private"
        }
        .into(),
    );
    configuration.command = vec!["sleep".into(), "480".into()];
    configuration.restart_policy = "no".into();
    let owned = resource(
        store,
        op,
        owner,
        &role,
        Action::ContainerCreate {
            config: Box::new(configuration),
        },
    )
    .await?;
    let result = Helper {
        store: store.clone(),
        docker: docker.clone(),
        owned,
        operation_id: op.id.clone(),
        active: true,
    };
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(op.id.clone())
            .or_default()
            .helpers
            .push(result.owned.clone());
        store.save(&journal).await?;
    }
    start(&docker, store, &result.owned).await?;
    Ok(result)
}
struct Quiesced {
    operation_id: String,
    store: Store,
    docker: Docker,
    containers: Vec<Owned>,
}
impl Quiesced {
    async fn finish_stop(&self, container: &Owned) -> std::result::Result<(), ApiError> {
        // The daemon may take the full 30-second shutdown grace period.
        let docker = self
            .docker
            .clone()
            .with_timeout(std::time::Duration::from_secs(40));
        let stopped = tokio::time::timeout(
            std::time::Duration::from_secs(45),
            docker.stop_container(
                &container.docker_id,
                Some(StopContainerOptions {
                    t: Some(30),
                    ..Default::default()
                }),
            ),
        )
        .await
        .map_err(|_| BackupError::Timeout)?;
        match stopped {
            Ok(())
            | Err(bollard::errors::Error::DockerResponseServerError {
                status_code: 304, ..
            }) => {}
            Err(error) => {
                // The original stop may still be completing after a restart.
                let observed = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                    loop {
                        let actual = verify(&self.docker, container, &self.store).await?;
                        if actual["State"]["Running"] == false {
                            return Ok::<_, ApiError>(());
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                })
                .await;
                if !matches!(observed, Ok(Ok(()))) {
                    return Err(crate::docker::docker_error(error));
                }
            }
        }
        let mut journal = self.store.journal.lock().await;
        let recovery = journal
            .backup_recovery
            .get_mut(&self.operation_id)
            .ok_or(ApiError::Internal)?;
        recovery.stopping = None;
        self.store.save(&journal).await
    }

    async fn resume(&mut self) -> std::result::Result<(), ApiError> {
        while let Some(container) = self.containers.last() {
            verify(&self.docker, container, &self.store).await?;
            let stopping = self
                .store
                .journal
                .lock()
                .await
                .backup_recovery
                .get(&self.operation_id)
                .is_some_and(|state| state.stopping.as_ref() == Some(&container.resource_id));
            if stopping {
                self.finish_stop(container).await?;
            }
            let state = self
                .docker
                .inspect_container(&container.docker_id, None)
                .await
                .map_err(crate::docker::docker_error)?;
            if state.state.and_then(|state| state.running) != Some(true) {
                self.docker
                    .start_container(&container.docker_id, None::<StartContainerOptions>)
                    .await
                    .map_err(crate::docker::docker_error)?;
            }
            let completed = self.containers.pop().ok_or(ApiError::Internal)?;
            let mut journal = self.store.journal.lock().await;
            if let Some(state) = journal.backup_recovery.get_mut(&self.operation_id) {
                state
                    .stopped
                    .retain(|r| r.resource_id != completed.resource_id);
            }
            self.store.save(&journal).await?;
        }
        Ok(())
    }
}
impl Drop for Quiesced {
    fn drop(&mut self) {
        if self.containers.is_empty() {
            return;
        }
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let mut pending = Self {
                operation_id: self.operation_id.clone(),
                store: self.store.clone(),
                docker: self.docker.clone(),
                containers: std::mem::take(&mut self.containers),
            };
            runtime.spawn(async move {
                let _ = pending.resume().await;
                pending.containers.clear();
            });
        }
    }
}

async fn quiesce_volume(
    store: &Store,
    op: &Operation,
    docker: &Docker,
    volume: &Owned,
    offline: bool,
) -> std::result::Result<(Quiesced, Option<(Owned, String)>), ApiError> {
    let candidates = docker
        .list_containers(Some(bollard::query_parameters::ListContainersOptions {
            all: true,
            ..Default::default()
        }))
        .await
        .map_err(crate::docker::docker_error)?;
    let mut selected = None;
    let mut guard = Quiesced {
        operation_id: op.id.clone(),
        store: store.clone(),
        docker: docker.clone(),
        containers: Vec::new(),
    };
    for candidate in candidates {
        let Some(id) = candidate.id else {
            continue;
        };
        let actual = serde_json::to_value(
            docker
                .inspect_container(&id, None)
                .await
                .map_err(crate::docker::docker_error)?,
        )
        .map_err(|_| ApiError::Internal)?;
        let Some(mount) = actual["Mounts"].as_array().and_then(|rows| {
            rows.iter()
                .find(|m| m["Type"] == "volume" && m["Name"] == volume.docker_id)
        }) else {
            continue;
        };
        let image = actual["Config"]["Image"].as_str().unwrap_or_default();
        let database_environment = actual["Config"]["Env"].as_array().is_some_and(|env| {
            env.iter().filter_map(Value::as_str).any(|v| {
                v.starts_with("PGDATA=")
                    || v.starts_with("MARIADB_MAJOR=")
                    || v.starts_with("MYSQL_MAJOR=")
            })
        });
        if image.contains("mariadb") || image.contains("postgres") || database_environment {
            return Err(ApiError::Validation);
        }
        let owned = store
            .journal
            .lock()
            .await
            .resources
            .values()
            .find(|r| r.kind == "container" && r.docker_id == id)
            .cloned()
            .ok_or(ApiError::Forbidden)?;
        verify(docker, &owned, store).await?;
        let destination = mount["Destination"]
            .as_str()
            .ok_or(ApiError::Internal)?
            .to_owned();
        if selected.is_none() {
            selected = Some((owned.clone(), destination));
        }
        if offline && actual["State"]["Running"] == true {
            {
                let mut journal = store.journal.lock().await;
                let recovery = journal.backup_recovery.entry(op.id.clone()).or_default();
                recovery.stopping = Some(owned.resource_id.clone());
                recovery.stopped.push(owned.clone());
                store.save(&journal).await?;
            }
            guard.containers.push(owned.clone());
            guard.finish_stop(&owned).await?;
        }
    }
    Ok((guard, selected))
}
async fn capture_volume(
    store: &Store,
    op: &Operation,
    temporary_bytes: u64,
    volume_id: &str,
    offline: bool,
    payload: &Path,
) -> std::result::Result<(Quiesced, u64), ApiError> {
    let docker = crate::docker::connect()?;
    let volume = own(store, volume_id, "volume").await?;
    verify(&docker, &volume, store).await?;
    let record = store.journal.lock().await;
    if record
        .databases
        .keys()
        .any(|id| component(id, "database-storage") == volume_id)
    {
        return Err(ApiError::Forbidden);
    }
    drop(record);
    let (guard, selected) = quiesce_volume(store, op, &docker, &volume, offline).await?;
    super::coordinator::stage(store, op, "volume_writers_checked", 20).await?;
    let mut temporary = None;
    let (container, path) = if let Some(source) = selected.filter(|_| !offline) {
        source
    } else {
        let h = helper(
            store,
            op,
            &volume.project_id,
            "busybox:1.37.0",
            vec![],
            vec![Mount {
                resource_id: volume_id.into(),
                destination: "/source".into(),
                read_only: true,
            }],
        )
        .await?;
        let source = (h.owned.clone(), "/source".into());
        temporary = Some(h);
        source
    };
    super::coordinator::stage(store, op, "reading_volume_archive", 25).await?;
    let raw = payload.join("files.raw.tar");
    let maximum = temporary_bytes / 3;
    docker_stream::archive(&docker, &container.docker_id, &path, &raw, maximum).await?;
    let normalized = payload.join("files.tar");
    normalize_archive(&raw, &normalized, maximum)?;
    std::fs::remove_file(&raw).map_err(|_| BackupError::Storage)?;
    let bytes = std::fs::metadata(&normalized)
        .map_err(|_| BackupError::Storage)?
        .len();
    if let Some(h) = temporary.as_mut() {
        h.finish().await?;
    }
    Ok((guard, bytes))
}

const CREATE_WORDPRESS_MAINTENANCE: &str = r#"set -C; umask 022; printf '%s' "$2" > "$1""#;
const CLEAR_WORDPRESS_MAINTENANCE: &str = r#"
if [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" -eq "${#2}" ] &&
   [ "$(head -c 1024 -- "$1")" = "$2" ]; then
    rm -- "$1"
fi
"#;

async fn set_wordpress_backup_maintenance(
    store: &Store,
    op: &Operation,
    marker: &super::models::WordpressMaintenance,
    enable: bool,
) -> std::result::Result<(), ApiError> {
    let docker = crate::docker::connect()?;
    let app = own(store, &marker.application.resource_id, "container").await?;
    if app.docker_id != marker.application.docker_id
        || app.resource_id != component(&app.project_id, "wordpress")
        || verify(&docker, &app, store).await?["State"]["Running"] != true
    {
        return Err(ApiError::Forbidden);
    }
    let content = format!(
        "<?php $upgrading = {}; /* backup {} */",
        marker.timestamp, op.id
    );
    let script = if enable {
        CREATE_WORDPRESS_MAINTENANCE
    } else {
        CLEAR_WORDPRESS_MAINTENANCE
    };
    docker_stream::command_to_file(
        &docker,
        &app.docker_id,
        vec![
            "sh".into(),
            "-ec".into(),
            script.into(),
            "syscraft".into(),
            "/var/www/html/.maintenance".into(),
            content,
        ],
        vec![],
        None,
        None,
        1024,
    )
    .await?;
    if !enable {
        let mut journal = store.journal.lock().await;
        if let Some(state) = journal.backup_recovery.get_mut(&op.id) {
            state.wordpress_maintenance = None;
        }
        store.save(&journal).await?;
    }
    Ok(())
}
/// Docker wraps volume contents in one directory. Strip it, validating every entry and link.
fn normalize_archive(source: &Path, target: &Path, maximum: u64) -> super::Result<()> {
    use std::{fs::OpenOptions, os::unix::fs::OpenOptionsExt, path::Component};
    let source = std::fs::File::open(source).map_err(|_| BackupError::Storage)?;
    let destination = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(target)
        .map_err(|_| BackupError::Storage)?;
    let mut input = tar::Archive::new(source);
    let mut output = tar::Builder::new(destination);
    let mut size = 0u64;
    for entry in input.entries().map_err(|_| BackupError::Integrity)? {
        let mut entry = entry.map_err(|_| BackupError::Integrity)?;
        let path = entry
            .path()
            .map_err(|_| BackupError::Integrity)?
            .into_owned();
        if path
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return Err(BackupError::Integrity);
        }
        let stripped = path.components().skip(1).collect::<std::path::PathBuf>();
        if stripped.as_os_str().is_empty() {
            continue;
        }
        let mut header = entry.header().clone();
        let kind = header.entry_type();
        if !kind.is_file() && !kind.is_dir() && !kind.is_symlink() && !kind.is_hard_link() {
            return Err(BackupError::Integrity);
        }
        if header.mode().map_err(|_| BackupError::Integrity)? & 0o6000 != 0 {
            return Err(BackupError::Integrity);
        }
        if let Some(link) = entry.link_name().map_err(|_| BackupError::Integrity)? {
            if link.is_absolute()
                || link.components().any(|c| {
                    matches!(
                        c,
                        Component::ParentDir | Component::RootDir | Component::Prefix(_)
                    )
                })
            {
                return Err(BackupError::Integrity);
            }
            if kind.is_hard_link() {
                return Err(BackupError::Integrity);
            }
        }
        size = size
            .checked_add(entry.size())
            .and_then(|v| v.checked_add(1024))
            .ok_or(BackupError::Limit)?;
        if size > maximum {
            return Err(BackupError::Limit);
        }
        header.set_cksum();
        output
            .append_data(&mut header, stripped, &mut entry)
            .map_err(|_| BackupError::Storage)?;
    }
    output.finish().map_err(|_| BackupError::Storage)
}
struct ReaderGuard {
    operation_id: String,
    store: Store,
    source: DatabaseSource,
    reader: Identifier,
    name: Identifier,
    owner: Option<Identifier>,
    engine: Engine,
    helper: Option<Helper>,
    active: bool,
}
impl ReaderGuard {
    async fn cleanup(&mut self) -> std::result::Result<(), ApiError> {
        if let Some(h) = self.helper.as_mut()
            && h.active
        {
            h.finish().await?;
        }
        let docker = crate::docker::connect()?;
        let (_, endpoint, _) =
            target(&docker, &self.store, &self.source.instance_id, self.engine).await?;
        let endpoint = endpoint.ok_or(ApiError::Conflict)?;
        let password = Password::new(self.source.admin_password.0.clone())?;
        let username = service_user(&self.source.instance_id, false);
        let mut scoped =
            Client::connect_database(self.engine, &endpoint, &username, &password, &self.name)
                .await?;
        scoped
            .revoke_backup_reader(&self.name, &self.reader, self.owner.as_ref())
            .await?;
        let mut admin = Client::connect(self.engine, &endpoint, &username, &password).await?;
        admin
            .delete_user(
                &self.reader,
                if self.engine == Engine::Mariadb {
                    Some("%")
                } else {
                    None
                },
                true,
            )
            .await?;
        self.active = false;
        let mut journal = self.store.journal.lock().await;
        if let Some(state) = journal.backup_recovery.get_mut(&self.operation_id) {
            state.readers.remove(self.reader.as_str());
        }
        self.store.save(&journal).await?;
        Ok(())
    }
}
impl Drop for ReaderGuard {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let mut pending = Self {
            operation_id: self.operation_id.clone(),
            store: self.store.clone(),
            source: self.source.clone(),
            reader: self.reader.clone(),
            name: self.name.clone(),
            owner: self.owner.clone(),
            engine: self.engine,
            helper: self.helper.take(),
            active: false,
        };
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let _ = pending.cleanup().await;
            });
        }
    }
}
async fn capture_database(
    store: &Store,
    op: &Operation,
    limits: &super::models::Limits,
    source: &DatabaseSource,
    payload: &Path,
) -> std::result::Result<(Value, u64), ApiError> {
    let docker = crate::docker::connect()?;
    let record = store
        .journal
        .lock()
        .await
        .databases
        .get(&source.instance_id)
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    if record.deleted || !record.initialized {
        return Err(ApiError::Forbidden);
    }
    let engine = record.configuration.engine;
    let name = Identifier::new(
        engine,
        record
            .databases
            .get(&source.database_id)
            .ok_or(ApiError::Forbidden)?,
    )?;
    let owner = record
        .owners
        .get(&source.database_id)
        .and_then(|id| record.users.get(id))
        .and_then(|v| v.split('@').next())
        .map(|name| Identifier::new(engine, name))
        .transpose()?;
    let (_, endpoint, actual) = target(&docker, store, &source.instance_id, engine).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let admin = Password::new(source.admin_password.0.clone())?;
    let mut client = Client::connect(
        engine,
        &endpoint,
        &service_user(&source.instance_id, false),
        &admin,
    )
    .await?;
    let version = client.health().await?.version;
    let (routines, events) = client.backup_capabilities(&name).await?;
    let maria_objects = if engine == Engine::Mariadb {
        Some(client.maria_schema_objects(&name).await?)
    } else {
        None
    };
    let reader = Identifier::new(engine, &format!("backup_{}", op.id.replace('-', "")))?;
    let password = Password::generate()?;
    client.create_backup_reader(&reader, &password).await?;
    let mut cleanup = ReaderGuard {
        operation_id: op.id.clone(),
        store: store.clone(),
        source: source.clone(),
        reader: reader.clone(),
        name: name.clone(),
        owner: owner.clone(),
        engine,
        helper: None,
        active: true,
    };
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(op.id.clone())
            .or_default()
            .readers
            .insert(
                reader.as_str().to_owned(),
                (source.instance_id.clone(), source.database_id.clone()),
            );
        store.save(&journal).await?;
    }
    let result = async {
  let mut scoped=Client::connect_database(engine,&endpoint,&service_user(&source.instance_id,false),&admin,&name).await?;
  scoped.grant_backup_reader(&name,&reader,owner.as_ref(),routines,events).await?;
  let image=actual["Image"].as_str().ok_or(ApiError::Internal)?;
  cleanup.helper=Some(helper(store,op,&source.instance_id,image,vec![component(&source.instance_id,"database-network")],vec![]).await?);
  let h=cleanup.helper.as_mut().ok_or(ApiError::Internal)?;
  let output=payload.join(if engine==Engine::Postgres{"database.dump"}else{"database.sql"});
  let host=crate::hosting::label_name(&source.instance_id,"database-instance");
  let (argv,env)=if engine==Engine::Postgres {
   (vec!["pg_dump".into(),"--format=custom".into(),"--no-owner".into(),"--no-privileges".into(),"--host".into(),host,"--username".into(),reader.as_str().into(),"--dbname".into(),name.as_str().into()],vec![format!("PGPASSWORD={}",password.expose()),"PGCONNECT_TIMEOUT=10".into()])
  }else{
   let config=format!("[client]\nuser={}\npassword={}\nhost={}\nprotocol=tcp\n",reader.as_str(),password.expose(),host);
   upload_secret(&docker,&h.owned.docker_id,config.as_bytes()).await?;
   let mut argv=vec!["mariadb-dump".into(),"--defaults-extra-file=/run/syscraft-backup.cnf".into(),"--single-transaction".into(),"--skip-lock-tables".into(),"--quick".into(),"--hex-blob".into(),"--triggers".into(),"--default-character-set=utf8mb4".into()];
   if routines{argv.push("--routines".into());}
if events{argv.push("--events".into());}argv.extend(["--".into(),name.as_str().into()]);(argv,vec![])
  };
  let bytes=docker_stream::command_to_file(&docker,&h.owned.docker_id,argv,env,Some(&output),None,limits.temporary_bytes/3).await?;
  h.finish().await?;
  Ok::<_,ApiError>((json!({"engine":engine,"engine_version":version,"database_name":name.as_str(),"routines":routines,"events":events,"dump_format":if engine==Engine::Postgres{"postgres_custom"}else{"mariadb_sql"}}),bytes))
 }.await;
    cleanup.cleanup().await?;
    result.map(|(mut metadata, bytes)| {
        if let Some(objects) = maria_objects {
            metadata["maria_objects"] = json!(objects);
        }
        (metadata, bytes)
    })
}
async fn upload_secret(
    docker: &Docker,
    id: &str,
    content: &[u8],
) -> std::result::Result<(), ApiError> {
    let mut archive = tar::Builder::new(Vec::new());
    let mut h = tar::Header::new_gnu();
    h.set_size(content.len() as u64);
    h.set_mode(0o600);
    h.set_uid(0);
    h.set_gid(0);
    h.set_cksum();
    archive
        .append_data(&mut h, "syscraft-backup.cnf", content)
        .map_err(|_| ApiError::Internal)?;
    docker
        .upload_to_container(
            id,
            Some(bollard::query_parameters::UploadToContainerOptions {
                path: "/run".into(),
                ..Default::default()
            }),
            bollard::body_full(archive.into_inner().map_err(|_| ApiError::Internal)?.into()),
        )
        .await
        .map_err(crate::docker::docker_error)
}
pub async fn capture(
    store: &Store,
    op: &Operation,
    session: &Session,
    source: &Source,
    consistency: &str,
) -> std::result::Result<(std::path::PathBuf, Manifest, u64), ApiError> {
    source.validate()?;
    if !["offline", "best_effort"].contains(&consistency) {
        return Err(ApiError::Validation);
    }
    let payload = session.workspace.join("payload");
    private_directory(&payload)?;
    let (metadata, bytes, files) = match source {
        Source::Database { database } => {
            let (meta, bytes) =
                capture_database(store, op, &session.limits, database, &payload).await?;
            (
                meta,
                bytes,
                vec![if meta_engine(database, store).await? == Engine::Postgres {
                    "database.dump".into()
                } else {
                    "database.sql".into()
                }],
            )
        }
        Source::Website {
            website_id,
            database,
        } => {
            let (site, backend_id, backend) = {
                let journal = store.journal.lock().await;
                let site = journal
                    .websites
                    .get(website_id)
                    .ok_or(ApiError::Forbidden)?;
                let backend_id = site.recovery_backend.as_deref().unwrap_or(website_id);
                let backend = journal
                    .websites
                    .get(backend_id)
                    .ok_or(ApiError::Forbidden)?;
                (site.clone(), backend_id.to_owned(), backend.clone())
            };
            if site.deleted
                || backend.deleted
                || backend.restore_pending
                || backend.server_id != site.server_id
                || backend.runtime.r#type != "wordpress"
                || backend.managed_database.as_ref().is_none_or(|b| {
                    b.instance_id != database.instance_id || b.database_id != database.database_id
                })
            {
                return Err(ApiError::Forbidden);
            }
            let maintenance = if consistency == "offline" {
                let application =
                    own(store, &component(&backend_id, "wordpress"), "container").await?;
                let docker = crate::docker::connect()?;
                if verify(&docker, &application, store).await?["State"]["Running"] == true {
                    let marker = super::models::WordpressMaintenance {
                        application,
                        timestamp: std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map_err(|_| ApiError::Internal)?
                            .as_secs(),
                    };
                    {
                        let mut journal = store.journal.lock().await;
                        journal
                            .backup_recovery
                            .entry(op.id.clone())
                            .or_default()
                            .wordpress_maintenance = Some(marker.clone());
                        store.save(&journal).await?;
                    }
                    Box::pin(set_wordpress_backup_maintenance(store, op, &marker, true)).await?;
                    Some(marker)
                } else {
                    None
                }
            } else {
                None
            };
            let captured = Box::pin(capture_volume(
                store,
                op,
                session.limits.temporary_bytes,
                &component(&backend_id, "files"),
                consistency == "offline",
                &payload,
            ))
            .await;
            let (mut guard, volume_bytes) = captured?;
            let database_capture = Box::pin(capture_database(
                store,
                op,
                &session.limits,
                database,
                &payload,
            ))
            .await;
            guard.resume().await?;
            if let Some(marker) = &maintenance {
                Box::pin(set_wordpress_backup_maintenance(store, op, marker, false)).await?;
            }
            let (mut meta, db_bytes) = database_capture?;
            meta["website"] = json!({"runtime":backend.runtime,"hostnames":site.hostnames});
            (
                meta,
                volume_bytes + db_bytes,
                vec!["files.tar".into(), "database.sql".into()],
            )
        }
        Source::Volume { volume_id } => {
            let (mut guard, bytes) = capture_volume(
                store,
                op,
                session.limits.temporary_bytes,
                volume_id,
                consistency == "offline",
                &payload,
            )
            .await?;
            guard.resume().await?;
            (
                json!({"volume_id":volume_id}),
                bytes,
                vec!["files.tar".into()],
            )
        }
        Source::Configuration { server_id, bundle } => {
            if server_id.is_empty() {
                return Err(ApiError::Validation);
            }
            let content = serde_json::to_vec(bundle).map_err(|_| ApiError::Validation)?;
            if content.len() > 8 * 1024 * 1024 {
                return Err(BackupError::Limit.into());
            }
            private_file(&payload.join("configuration.json"), &content)?;
            (
                json!({"schema":"syscraft-recovery-v1"}),
                content.len() as u64,
                vec!["configuration.json".into()],
            )
        }
    };
    let manifest = Manifest {
        format: 1,
        resource_type: source.kind().into(),
        resource_id: source.resource_id().into(),
        server_identity: store.identity.clone(),
        engine_version: metadata["engine_version"].as_str().map(str::to_owned),
        consistency: consistency.into(),
        agent_version: env!("CARGO_PKG_VERSION").into(),
        created_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| ApiError::Internal)?
            .as_secs(),
        files,
        metadata,
    };
    private_file(
        &payload.join("manifest.json"),
        &serde_json::to_vec(&manifest).map_err(|_| ApiError::Internal)?,
    )?;
    Ok((payload, manifest, bytes))
}
async fn meta_engine(
    source: &DatabaseSource,
    store: &Store,
) -> std::result::Result<Engine, ApiError> {
    store
        .journal
        .lock()
        .await
        .databases
        .get(&source.instance_id)
        .map(|r| r.configuration.engine)
        .ok_or(ApiError::Forbidden)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wordpress_file_verification_requires_regular_core_and_configuration_files() {
        let root = std::env::temp_dir().join(format!("syscraft-archive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("files.tar");
        for files in [
            &["wp-config.php", "wp-admin/index.php"][..],
            &[
                "wp-config.php",
                "wp-admin/index.php",
                "wp-includes/version.php",
            ][..],
        ] {
            let mut archive = tar::Builder::new(std::fs::File::create(&path).unwrap());
            for name in files {
                let mut header = tar::Header::new_gnu();
                header.set_mode(0o640);
                header.set_uid(33);
                header.set_gid(33);
                header.set_size(1);
                header.set_cksum();
                archive.append_data(&mut header, name, &[0_u8][..]).unwrap();
            }
            archive.finish().unwrap();
            assert!(verify_file_archive(&path, false).is_ok());
            assert_eq!(verify_file_archive(&path, true).is_ok(), files.len() == 3);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    fn archive_fixture(path: &Path, link: Option<&str>, mode: u32) {
        let mut archive = tar::Builder::new(std::fs::File::create(path).unwrap());
        let mut h = tar::Header::new_gnu();
        h.set_path("html/wp-config.php").unwrap();
        h.set_mode(mode);
        h.set_uid(33);
        h.set_gid(33);
        if let Some(link) = link {
            h.set_entry_type(tar::EntryType::Symlink);
            h.set_link_name(link).unwrap();
            h.set_size(0);
            h.set_cksum();
            archive.append(&h, &b""[..]).unwrap();
        } else {
            h.set_entry_type(tar::EntryType::Regular);
            h.set_size(7);
            h.set_cksum();
            archive.append(&h, &b"content"[..]).unwrap();
        }
        archive.finish().unwrap();
    }
    #[test]
    fn normalizes_volume_archives_and_preserves_file_ownership_without_execution() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("syscraft-archive-{}", uuid::Uuid::new_v4()));
        private_directory(&root).unwrap();
        archive_fixture(&root.join("input"), None, 0o640);
        normalize_archive(&root.join("input"), &root.join("output"), 1048576).unwrap();
        let mut archive = tar::Archive::new(std::fs::File::open(root.join("output")).unwrap());
        let mut entries = archive.entries().unwrap();
        let entry = entries.next().unwrap().unwrap();
        assert_eq!(entry.path().unwrap(), Path::new("wp-config.php"));
        assert_eq!(entry.header().uid().unwrap(), 33);
        assert_eq!(entry.header().mode().unwrap(), 0o640);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_escaping_links_setuid_files_and_excessive_archives() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("syscraft-unsafe-archive-{}", uuid::Uuid::new_v4()));
        private_directory(&root).unwrap();
        archive_fixture(&root.join("link"), Some("../../outside"), 0o777);
        assert!(normalize_archive(&root.join("link"), &root.join("a"), 1048576).is_err());
        archive_fixture(&root.join("setuid"), None, 0o4640);
        assert!(normalize_archive(&root.join("setuid"), &root.join("b"), 1048576).is_err());
        archive_fixture(&root.join("large"), None, 0o640);
        assert!(normalize_archive(&root.join("large"), &root.join("c"), 10).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DatabaseRestoreTarget {
    pub instance_id: String,
    pub database_id: String,
    pub account_id: String,
    pub name: String,
    pub password: Secret,
    pub instance: crate::databases::InstanceSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overwrite: Option<DatabaseOverwriteTarget>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DatabaseOverwriteTarget {
    pub database_id: String,
    pub owner_id: String,
    pub name: String,
    pub password: Secret,
}

impl std::fmt::Debug for DatabaseRestoreTarget {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("DatabaseRestoreTarget")
            .field("instance_id", &self.instance_id)
            .field("database_id", &self.database_id)
            .finish_non_exhaustive()
    }
}

impl DatabaseRestoreTarget {
    fn account(&self) -> String {
        format!("restore_{}", self.account_id.replace('-', ""))
    }

    pub fn validate(&self, op: &Operation, source: &str) -> std::result::Result<(), ApiError> {
        for id in [&self.instance_id, &self.database_id, &self.account_id] {
            identifier(id)?;
        }
        if self.database_id == source
            || self.account_id != component(&self.database_id, "restore-account")
            || self.instance.command != "inspect"
            || self.instance.bootstrap_password.is_some()
            || self.password.0.len() != 64
            || !self.password.0.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(ApiError::Validation);
        }
        Identifier::new(self.instance.configuration.engine, &self.name)?;
        if let Some(overwrite) = &self.overwrite {
            identifier(&overwrite.database_id)?;
            identifier(&overwrite.owner_id)?;
            if overwrite.database_id == self.database_id
                || overwrite.owner_id == self.account_id
                || overwrite.name == self.name
            {
                return Err(ApiError::Validation);
            }
            Identifier::new(self.instance.configuration.engine, &overwrite.name)?;
            Password::new(overwrite.password.0.clone())?;
        }
        let mut instance_op = op.clone();
        instance_op.resource_id = self.instance_id.clone();
        instance_op.project_id = self.instance_id.clone();
        self.instance.validate(&instance_op)
    }
}

async fn postgres_restore_owner(
    store: &Store,
    staging: &DatabaseRestoreTarget,
    live: &DatabaseOverwriteTarget,
) -> std::result::Result<Identifier, ApiError> {
    let journal = store.journal.lock().await;
    let instance = journal
        .databases
        .get(&staging.instance_id)
        .ok_or(ApiError::Forbidden)?;
    let grant_prefix = format!("{}:", live.database_id);
    let owner_grant = format!("{grant_prefix}{}", live.owner_id);
    if instance.databases.get(&live.database_id) != Some(&live.name)
        || instance.owners.get(&live.database_id) != Some(&live.owner_id)
        || instance
            .grants
            .keys()
            .any(|grant| grant.starts_with(&grant_prefix) && grant != &owner_grant)
    {
        return Err(ApiError::Conflict);
    }
    let username = instance
        .users
        .get(&live.owner_id)
        .and_then(|identity| identity.strip_suffix('@'))
        .ok_or(ApiError::Forbidden)?;
    Ok(Identifier::new(Engine::Postgres, username)?)
}

async fn maria_restore_account(
    store: &Store,
    staging: &DatabaseRestoreTarget,
    live: &DatabaseOverwriteTarget,
) -> std::result::Result<(Identifier, syscraft_database::models::Permissions), ApiError> {
    let journal = store.journal.lock().await;
    let instance = journal
        .databases
        .get(&staging.instance_id)
        .ok_or(ApiError::Forbidden)?;
    let prefix = format!("{}:", live.database_id);
    let grant = format!("{prefix}{}", live.owner_id);
    if instance.databases.get(&live.database_id) != Some(&live.name)
        || instance
            .grants
            .keys()
            .any(|key| key.starts_with(&prefix) && key != &grant)
    {
        return Err(ApiError::Conflict);
    }
    let username = instance
        .users
        .get(&live.owner_id)
        .and_then(|identity| identity.strip_suffix("@%"))
        .ok_or(ApiError::Forbidden)?;
    let policy = instance
        .grants
        .get(&grant)
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    Ok((Identifier::new(Engine::Mariadb, username)?, policy))
}

pub(super) async fn restore_database(
    store: &Store,
    op: &Operation,
    session: &Session,
    target_spec: &DatabaseRestoreTarget,
    directory: &Path,
    manifest: &Manifest,
) -> std::result::Result<Value, ApiError> {
    use crate::database_provisioning::{LogicalOperation, execute};
    use syscraft_database::models::{PermissionPreset, Permissions};

    let engine = target_spec.instance.configuration.engine;
    let compatible = store
        .journal
        .lock()
        .await
        .databases
        .get(&target_spec.instance_id)
        .is_some_and(|current| {
            current.initialized
                && !current.deleted
                && current.configuration.engine == engine
                && current.configuration.version == target_spec.instance.configuration.version
                && !current.databases.contains_key(&target_spec.database_id)
                && !current.users.contains_key(&target_spec.account_id)
        });
    if !compatible {
        return Err(ApiError::Conflict);
    }
    if serde_json::to_value(engine).map_err(|_| ApiError::Internal)? != manifest.metadata["engine"]
        || !manifest.engine_version.as_deref().is_some_and(|source| {
            let version = &target_spec.instance.configuration.version;
            source.starts_with(&format!("{version}.")) || source == version
        })
        || (engine == Engine::Mariadb && manifest.metadata["events"].as_bool().is_none())
    {
        return Err(BackupError::Integrity.into());
    }
    let import_file = if engine == Engine::Mariadb {
        scoped_maria_dump(session, directory).await?
    } else {
        directory.join("database.dump")
    };
    let docker = crate::docker::connect()?;
    let (_, endpoint, actual) = target(&docker, store, &target_spec.instance_id, engine).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let mut instance_op = op.clone();
    instance_op.resource_id = target_spec.instance_id.clone();
    instance_op.project_id = target_spec.instance_id.clone();
    let account = target_spec.account();
    let maria = engine == Engine::Mariadb;
    let host = maria.then(|| "%".to_owned());
    let mut admin = Client::connect(
        engine,
        &endpoint,
        &service_user(&target_spec.instance_id, false),
        &Password::new(target_spec.instance.admin_password.clone())?,
    )
    .await?;
    let name = Identifier::new(engine, &target_spec.name)?;
    let account_name = Identifier::new(engine, &account)?;
    let live_identity = if let Some(live) = &target_spec.overwrite
        && !maria
    {
        let owner = postgres_restore_owner(store, target_spec, live).await?;
        let live_name = Identifier::new(engine, &live.name)?;
        let oid = admin
            .postgres_overwrite_target_oid(&live_name, &owner)
            .await?;
        Client::verify_password(
            engine,
            &endpoint,
            &owner,
            &Password::new(live.password.0.clone())?,
            Some(&live_name),
        )
        .await?;
        Some((owner, oid))
    } else {
        None
    };
    let maria_identity = if let Some(live) = &target_spec.overwrite
        && maria
    {
        let account = maria_restore_account(store, target_spec, live).await?;
        Client::verify_password(
            engine,
            &endpoint,
            &account.0,
            &Password::new(live.password.0.clone())?,
            Some(&Identifier::new(engine, &live.name)?),
        )
        .await?;
        Some(account)
    } else {
        None
    };
    if admin.database_exists(&name).await?
        || admin.user_exists(&account_name, host.as_deref()).await?
    {
        return Err(ApiError::Conflict);
    }
    drop(admin);
    super::coordinator::stage(store, op, "provisioning_restore_target", 35).await?;
    execute(
        store,
        &instance_op,
        &target_spec.instance,
        &endpoint,
        &LogicalOperation::CreateUser {
            id: target_spec.account_id.clone(),
            username: account.clone(),
            host: host.clone(),
            acknowledge_wildcard: maria,
            password: target_spec.password.0.clone(),
        },
    )
    .await?;

    let result = async {
        execute(
            store,
            &instance_op,
            &target_spec.instance,
            &endpoint,
            &LogicalOperation::CreateDatabase {
                id: target_spec.database_id.clone(),
                name: target_spec.name.clone(),
                owner_id: (!maria).then(|| target_spec.account_id.clone()),
            },
        )
        .await?;
        if maria {
            execute(
                store,
                &instance_op,
                &target_spec.instance,
                &endpoint,
                &LogicalOperation::Permissions {
                    database_id: target_spec.database_id.clone(),
                    user_id: target_spec.account_id.clone(),
                    policy: Permissions::preset(engine, PermissionPreset::ApplicationOwner),
                },
            )
            .await?;
        }
        let image = actual["Image"].as_str().ok_or(ApiError::Internal)?;
        let mut container = helper(
            store,
            op,
            &target_spec.instance_id,
            image,
            vec![component(&target_spec.instance_id, "database-network")],
            vec![],
        )
        .await?;
        let hostname = crate::hosting::label_name(&target_spec.instance_id, "database-instance");
        let outcome = async {
            let (argv, environment) = if maria {
                (
                    prepare_maria_import(
                        &container,
                        &hostname,
                        &account,
                        &target_spec.password.0,
                        &target_spec.name,
                    )
                    .await?,
                    vec![],
                )
            } else {
                (
                    vec![
                        "pg_restore".into(),
                        "--no-owner".into(),
                        "--no-privileges".into(),
                        "--single-transaction".into(),
                        format!("--host={hostname}"),
                        format!("--username={account}"),
                        format!("--dbname={}", target_spec.name),
                    ],
                    vec![
                        format!("PGPASSWORD={}", target_spec.password.0),
                        "PGCONNECT_TIMEOUT=10".into(),
                    ],
                )
            };
            super::coordinator::stage(store, op, "importing_logical_backup", 60).await?;
            tokio::time::timeout(
                std::time::Duration::from_secs(session.limits.timeout_seconds),
                docker_stream::command_to_file(
                    &docker,
                    &container.owned.docker_id,
                    argv,
                    environment,
                    None,
                    Some(&import_file),
                    session.limits.temporary_bytes,
                ),
            )
            .await
            .map_err(|_| BackupError::Timeout)??;
            Ok::<_, ApiError>(())
        }
        .await;
        container.finish().await?;
        outcome?;
        let signature = Client::verify_restored_database(
            engine,
            &endpoint,
            &account_name,
            &Password::new(target_spec.password.0.clone())?,
            &name,
        )
        .await?;
        if maria {
            let mut restored = Client::connect_database(
                engine,
                &endpoint,
                &service_user(&target_spec.instance_id, false),
                &Password::new(target_spec.instance.admin_password.clone())?,
                &name,
            )
            .await?;
            let policy = Permissions::preset(engine, PermissionPreset::ApplicationOwner);
            verify_maria_objects(&mut restored, &name, manifest).await?;
            if !restored
                .verify_maria_restore_scope(&name, &account_name, &policy)
                .await?
                || (manifest.metadata["routines"] == true
                    && !restored.backup_capabilities(&name).await?.0)
                || !restored
                    .verify_disabled_events(&name, manifest.metadata["events"] == true)
                    .await?
            {
                return Err(BackupError::Integrity.into());
            }
        }
        Ok::<_, ApiError>(json!({
            "verification":"restore_tested",
            "restored_resource_id":target_spec.database_id,
            "verified_tables":signature.len(),
        }))
    }
    .await;

    if result.is_err() {
        let database_owned = store
            .journal
            .lock()
            .await
            .databases
            .get(&target_spec.instance_id)
            .is_some_and(|entry| {
                entry.databases.get(&target_spec.database_id) == Some(&target_spec.name)
            });
        if database_owned {
            execute(
                store,
                &instance_op,
                &target_spec.instance,
                &endpoint,
                &LogicalOperation::DeleteDatabase {
                    id: target_spec.database_id.clone(),
                    name: target_spec.name.clone(),
                    acknowledge_no_backup: true,
                },
            )
            .await
            .map_err(|_| ApiError::Internal)?;
        }
        execute(
            store,
            &instance_op,
            &target_spec.instance,
            &endpoint,
            &LogicalOperation::DeleteUser {
                id: target_spec.account_id.clone(),
                username: account,
                host,
                acknowledge_wildcard: maria,
            },
        )
        .await
        .map_err(|_| ApiError::Internal)?;
    }
    if let (Ok(result), Some(live), Some(identity)) =
        (&result, &target_spec.overwrite, live_identity)
    {
        return Box::pin(cutover_postgres_restore(
            store,
            op,
            target_spec,
            live,
            &endpoint,
            identity,
            result["verified_tables"]
                .as_u64()
                .ok_or(ApiError::Internal)? as usize,
        ))
        .await;
    }
    if let (Ok(result), Some(live), Some(account)) =
        (&result, &target_spec.overwrite, maria_identity)
    {
        return Box::pin(cutover_maria_restore(
            store,
            op,
            target_spec,
            live,
            &endpoint,
            account,
            result["verified_tables"]
                .as_u64()
                .ok_or(ApiError::Internal)? as usize,
        ))
        .await;
    }
    result
}

async fn cutover_maria_restore(
    store: &Store,
    op: &Operation,
    staging: &DatabaseRestoreTarget,
    live: &DatabaseOverwriteTarget,
    endpoint: &syscraft_database::client::Target,
    (account, policy): (Identifier, syscraft_database::models::Permissions),
    verified_tables: usize,
) -> std::result::Result<Value, ApiError> {
    let engine = Engine::Mariadb;
    let stage_name = Identifier::new(engine, &staging.name)?;
    let live_name = Identifier::new(engine, &live.name)?;
    let rollback = Identifier::new(engine, &format!("rollback_{}", op.id.replace('-', "")))?;
    let mut admin = Client::connect(
        engine,
        endpoint,
        &service_user(&staging.instance_id, false),
        &Password::new(staging.instance.admin_password.clone())?,
    )
    .await?;
    let mut monitor = Client::connect(
        engine,
        endpoint,
        &service_user(&staging.instance_id, true),
        &Password::new(staging.instance.monitor_password.clone())?,
    )
    .await?;
    if admin.database_exists(&rollback).await?
        || !admin
            .verify_maria_restore_scope(&live_name, &account, &policy)
            .await?
    {
        return Err(ApiError::Conflict);
    }
    let original_tables = monitor.maria_table_identities(&live_name).await?;
    let staged_tables = monitor.maria_table_identities(&stage_name).await?;
    if original_tables.is_empty() && staged_tables.is_empty() {
        return Err(ApiError::Conflict);
    }
    let checkpoint = super::models::MariaExchange {
        rollback: rollback.as_str().into(),
        original_tables,
        staged_tables,
        verified_tables,
    };
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(op.id.clone())
            .or_default()
            .maria_exchange = Some(checkpoint.clone());
        store.save(&journal).await?;
    }
    super::coordinator::stage(store, op, "exchanging_mariadb_tables", 85).await?;
    admin.create_database(&rollback, None).await?;
    if monitor.maria_account_has_sessions(&account).await? {
        return Err(ApiError::Conflict);
    }
    admin
        .exchange_maria_tables(&mut monitor, &live_name, &stage_name, &rollback)
        .await?;
    if monitor.maria_table_identities(&live_name).await? != checkpoint.staged_tables
        || monitor.maria_table_identities(&rollback).await? != checkpoint.original_tables
    {
        return Err(BackupError::Integrity.into());
    }
    finish_maria_restore(
        store,
        staging,
        live,
        endpoint,
        (account, policy),
        &checkpoint,
        &mut admin,
    )
    .await
}

async fn finish_maria_restore(
    store: &Store,
    staging: &DatabaseRestoreTarget,
    live: &DatabaseOverwriteTarget,
    endpoint: &syscraft_database::client::Target,
    (account, policy): (Identifier, syscraft_database::models::Permissions),
    checkpoint: &super::models::MariaExchange,
    admin: &mut Client,
) -> std::result::Result<Value, ApiError> {
    let engine = Engine::Mariadb;
    let stage_name = Identifier::new(engine, &staging.name)?;
    let live_name = Identifier::new(engine, &live.name)?;
    let rollback = Identifier::new(engine, &checkpoint.rollback)?;
    let restored = Client::verify_restored_database(
        engine,
        endpoint,
        &account,
        &Password::new(live.password.0.clone())?,
        &live_name,
    )
    .await?;
    if restored.len() != checkpoint.verified_tables {
        return Err(BackupError::Integrity.into());
    }
    if !admin
        .verify_maria_restore_scope(&rollback, &account, &policy)
        .await?
    {
        admin
            .maria_permissions(&rollback, &account, "%", true, &policy)
            .await?;
    }
    if admin.database_exists(&stage_name).await? {
        if !admin.maria_empty_schema(&stage_name).await? {
            return Err(ApiError::Conflict);
        }
        admin.delete_database(&stage_name).await?;
    }
    let mut journal = store.journal.lock().await;
    let instance = journal
        .databases
        .get_mut(&staging.instance_id)
        .ok_or(ApiError::Internal)?;
    instance
        .databases
        .insert(staging.database_id.clone(), rollback.as_str().into());
    instance
        .grants
        .remove(&format!("{}:{}", staging.database_id, staging.account_id));
    instance
        .grants
        .insert(format!("{}:{}", staging.database_id, live.owner_id), policy);
    store.save(&journal).await?;
    Ok(json!({
        "verification": "restore_tested",
        "restored_resource_id": live.database_id,
        "rollback_database": rollback.as_str(),
        "rollback_resource_id": staging.database_id,
        "verified_tables": checkpoint.verified_tables,
    }))
}

pub(crate) async fn recover_maria_exchange(
    store: &Store,
    op: &Operation,
    spec: &super::coordinator::Spec,
) -> std::result::Result<Option<Value>, ApiError> {
    let super::coordinator::Request::RestoreDatabase {
        target: staging, ..
    } = &spec.request
    else {
        return Ok(None);
    };
    let Some(live) = &staging.overwrite else {
        return Ok(None);
    };
    let recovery = store
        .journal
        .lock()
        .await
        .backup_recovery
        .get(&op.id)
        .cloned()
        .unwrap_or_default();
    let Some(checkpoint) = recovery.maria_exchange else {
        return Ok(None);
    };
    spec.validate(op)?;
    let engine = Engine::Mariadb;
    if staging.instance.configuration.engine != engine
        || checkpoint.rollback != format!("rollback_{}", op.id.replace('-', ""))
    {
        return Err(ApiError::Forbidden);
    }
    let account = maria_restore_account(store, staging, live).await?;
    let docker = crate::docker::connect()?;
    let (_, endpoint, _) = target(&docker, store, &staging.instance_id, engine).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let mut admin = Client::connect(
        engine,
        &endpoint,
        &service_user(&staging.instance_id, false),
        &Password::new(staging.instance.admin_password.clone())?,
    )
    .await?;
    let mut monitor = Client::connect(
        engine,
        &endpoint,
        &service_user(&staging.instance_id, true),
        &Password::new(staging.instance.monitor_password.clone())?,
    )
    .await?;
    let live_name = Identifier::new(engine, &live.name)?;
    let rollback = Identifier::new(engine, &checkpoint.rollback)?;
    if !admin.database_exists(&rollback).await?
        || monitor.maria_table_identities(&live_name).await? != checkpoint.staged_tables
        || monitor.maria_table_identities(&rollback).await? != checkpoint.original_tables
    {
        return Err(ApiError::Conflict);
    }
    let result = finish_maria_restore(
        store,
        staging,
        live,
        &endpoint,
        account,
        &checkpoint,
        &mut admin,
    )
    .await?;
    if let Some(workspace) = recovery.workspace {
        super::repository::remove_recorded_workspace(&super::coordinator::root(), &workspace)?;
    }
    Ok(Some(result))
}

async fn cutover_postgres_restore(
    store: &Store,
    op: &Operation,
    staging: &DatabaseRestoreTarget,
    live: &DatabaseOverwriteTarget,
    endpoint: &syscraft_database::client::Target,
    (owner, original_oid): (Identifier, i64),
    verified_tables: usize,
) -> std::result::Result<Value, ApiError> {
    let stage_name = Identifier::new(Engine::Postgres, &staging.name)?;
    let live_name = Identifier::new(Engine::Postgres, &live.name)?;
    let rollback = Identifier::new(
        Engine::Postgres,
        &format!("rollback_{}", op.id.replace('-', "")),
    )?;
    let provisioner = service_user(&staging.instance_id, false);
    let password = Password::new(staging.instance.admin_password.clone())?;
    let mut admin = Client::connect(Engine::Postgres, endpoint, &provisioner, &password).await?;
    if admin.postgres_database_oid(&rollback).await?.is_some() {
        return Err(ApiError::Conflict);
    }
    if admin
        .postgres_overwrite_target_oid(&live_name, &owner)
        .await?
        != original_oid
    {
        return Err(ApiError::Conflict);
    }
    let staged_oid = admin
        .postgres_database_oid(&stage_name)
        .await?
        .ok_or(ApiError::Conflict)?;
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(op.id.clone())
            .or_default()
            .postgres_exchange = Some(super::models::PostgresExchange {
            original_oid,
            staged_oid,
            verified_tables,
        });
        store.save(&journal).await?;
    }
    super::coordinator::stage(store, op, "preparing_database_cutover", 80).await?;
    let mut prepared = Client::connect_database(
        Engine::Postgres,
        endpoint,
        &provisioner,
        &password,
        &stage_name,
    )
    .await?;
    prepared
        .prepare_postgres_cutover_owner(
            staged_oid,
            &Identifier::new(Engine::Postgres, &staging.account())?,
            &owner,
        )
        .await?;
    let owner_policy = store
        .journal
        .lock()
        .await
        .databases
        .get(&staging.instance_id)
        .and_then(|instance| {
            instance
                .grants
                .get(&format!("{}:{}", live.database_id, live.owner_id))
        })
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    prepared
        .postgres_permissions(&stage_name, &owner, &owner, &owner_policy)
        .await?;
    drop(prepared);
    Client::verify_password(
        Engine::Postgres,
        endpoint,
        &owner,
        &Password::new(live.password.0.clone())?,
        Some(&stage_name),
    )
    .await?;
    super::coordinator::stage(store, op, "exchanging_postgres_databases", 90).await?;
    admin
        .exchange_postgres_databases(
            (&live_name, original_oid),
            (&stage_name, staged_oid),
            &rollback,
        )
        .await?;
    finish_postgres_restore(
        store,
        staging,
        live,
        endpoint,
        &owner,
        &rollback,
        verified_tables,
    )
    .await
}

async fn finish_postgres_restore(
    store: &Store,
    staging: &DatabaseRestoreTarget,
    live: &DatabaseOverwriteTarget,
    endpoint: &syscraft_database::client::Target,
    owner: &Identifier,
    rollback: &Identifier,
    verified_tables: usize,
) -> std::result::Result<Value, ApiError> {
    let restored = Client::verify_restored_database(
        Engine::Postgres,
        endpoint,
        owner,
        &Password::new(live.password.0.clone())?,
        &Identifier::new(Engine::Postgres, &live.name)?,
    )
    .await?;
    if restored.len() != verified_tables {
        return Err(BackupError::Integrity.into());
    }
    let mut journal = store.journal.lock().await;
    let instance = journal
        .databases
        .get_mut(&staging.instance_id)
        .ok_or(ApiError::Internal)?;
    let owner_policy = instance
        .grants
        .get(&format!("{}:{}", live.database_id, live.owner_id))
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    instance
        .databases
        .insert(staging.database_id.clone(), rollback.as_str().into());
    instance
        .owners
        .insert(staging.database_id.clone(), live.owner_id.clone());
    instance
        .grants
        .remove(&format!("{}:{}", staging.database_id, staging.account_id));
    instance.grants.insert(
        format!("{}:{}", staging.database_id, live.owner_id),
        owner_policy,
    );
    store.save(&journal).await?;
    Ok(json!({
        "verification": "restore_tested",
        "restored_resource_id": live.database_id,
        "rollback_database": rollback.as_str(),
        "rollback_resource_id": staging.database_id,
        "verified_tables": verified_tables,
    }))
}

pub(crate) async fn recover_postgres_exchange(
    store: &Store,
    op: &Operation,
    spec: &super::coordinator::Spec,
) -> std::result::Result<Option<Value>, ApiError> {
    use syscraft_database::models::PostgresCutoverState;
    let super::coordinator::Request::RestoreDatabase {
        target: staging, ..
    } = &spec.request
    else {
        return Ok(None);
    };
    let Some(live) = &staging.overwrite else {
        return Ok(None);
    };
    if staging.instance.configuration.engine != Engine::Postgres {
        return Ok(None);
    }
    let checkpoint = store
        .journal
        .lock()
        .await
        .backup_recovery
        .get(&op.id)
        .and_then(|state| state.postgres_exchange.clone());
    let Some(checkpoint) = checkpoint else {
        return Ok(None);
    };
    spec.validate(op)?;
    let owner = postgres_restore_owner(store, staging, live).await?;
    let docker = crate::docker::connect()?;
    let (_, endpoint, _) = target(&docker, store, &staging.instance_id, Engine::Postgres).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let live_name = Identifier::new(Engine::Postgres, &live.name)?;
    let stage_name = Identifier::new(Engine::Postgres, &staging.name)?;
    let rollback = Identifier::new(
        Engine::Postgres,
        &format!("rollback_{}", op.id.replace('-', "")),
    )?;
    let mut admin = Client::connect(
        Engine::Postgres,
        &endpoint,
        &service_user(&staging.instance_id, false),
        &Password::new(staging.instance.admin_password.clone())?,
    )
    .await?;
    if admin
        .postgres_cutover_state(
            (&live_name, checkpoint.original_oid),
            (&stage_name, checkpoint.staged_oid),
            &rollback,
        )
        .await?
        != PostgresCutoverState::Committed
    {
        return Err(ApiError::Conflict);
    }
    let result = finish_postgres_restore(
        store,
        staging,
        live,
        &endpoint,
        &owner,
        &rollback,
        checkpoint.verified_tables,
    )
    .await?;
    let workspace = store
        .journal
        .lock()
        .await
        .backup_recovery
        .get(&op.id)
        .and_then(|state| state.workspace.clone());
    if let Some(workspace) = workspace {
        super::repository::remove_recorded_workspace(&super::coordinator::root(), &workspace)?;
    }
    Ok(Some(result))
}

async fn discard_interrupted_database(
    store: &Store,
    op: &Operation,
    restored: &DatabaseRestoreTarget,
) -> std::result::Result<bool, ApiError> {
    use crate::database_provisioning::{LogicalOperation, execute};

    let mut instance_op = op.clone();
    instance_op.resource_id = restored.instance_id.clone();
    instance_op.project_id = restored.instance_id.clone();
    let engine = restored.instance.configuration.engine;
    let account = restored.account();
    let host = (engine == Engine::Mariadb).then(|| "%".to_owned());
    let (database_owned, account_owned) = {
        let journal = store.journal.lock().await;
        let checkpoint = journal
            .operations
            .get(&op.id)
            .and_then(|r| r.result.as_ref());
        let importing = checkpoint
            .and_then(|result| result["steps"].as_array())
            .is_some_and(|steps| steps.iter().any(|step| step == "importing_logical_backup"));
        if !importing {
            return Ok(false);
        }
        let entry = journal
            .databases
            .get(&restored.instance_id)
            .ok_or(ApiError::Forbidden)?;
        if entry.deleted
            || !entry.initialized
            || entry.configuration.engine != engine
            || entry.configuration.version != restored.instance.configuration.version
        {
            return Err(ApiError::Conflict);
        }
        let database = entry.databases.get(&restored.database_id);
        let user = entry.users.get(&restored.account_id);
        let identity = format!("{account}@{}", host.as_deref().unwrap_or_default());
        if database.is_some_and(|name| name != &restored.name)
            || user.is_some_and(|name| name != &identity)
            || (database.is_some() && user.is_none())
            || entry
                .associations
                .values()
                .any(|id| id == &restored.database_id)
            || entry.grants.keys().any(|grant| {
                grant.starts_with(&format!("{}:", restored.database_id))
                    && grant != &format!("{}:{}", restored.database_id, restored.account_id)
            })
        {
            return Err(ApiError::Forbidden);
        }
        (database.is_some(), user.is_some())
    };
    let docker = crate::docker::connect()?;
    let (_, endpoint, _) = target(&docker, store, &restored.instance_id, engine).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let mut admin = Client::connect(
        engine,
        &endpoint,
        &service_user(&restored.instance_id, false),
        &Password::new(restored.instance.admin_password.clone())?,
    )
    .await?;
    let name = Identifier::new(engine, &restored.name)?;
    let account_name = Identifier::new(engine, &account)?;
    let database_exists = admin.database_exists(&name).await?;
    let account_exists = admin.user_exists(&account_name, host.as_deref()).await?;
    if database_exists != database_owned || account_exists != account_owned {
        return Ok(false);
    }
    if account_owned {
        Client::verify_password(
            engine,
            &endpoint,
            &account_name,
            &Password::new(restored.password.0.clone())?,
            database_owned.then_some(&name),
        )
        .await?;
    }
    drop(admin);
    if database_owned {
        let mut monitor = Client::connect(
            engine,
            &endpoint,
            &service_user(&restored.instance_id, true),
            &Password::new(restored.instance.monitor_password.clone())?,
        )
        .await?;
        if monitor.database_information(&name).await?.connections != 0 {
            return Ok(false);
        }
        execute(
            store,
            &instance_op,
            &restored.instance,
            &endpoint,
            &LogicalOperation::DeleteDatabase {
                id: restored.database_id.clone(),
                name: restored.name.clone(),
                acknowledge_no_backup: true,
            },
        )
        .await?;
    }
    if account_owned {
        execute(
            store,
            &instance_op,
            &restored.instance,
            &endpoint,
            &LogicalOperation::DeleteUser {
                id: restored.account_id.clone(),
                username: account,
                host,
                acknowledge_wildcard: engine == Engine::Mariadb,
            },
        )
        .await?;
    }
    Ok(true)
}

pub(super) async fn restore_volume(
    store: &Store,
    op: &Operation,
    session: &Session,
    archive: &Path,
    name: &str,
    overwrite_resource_id: Option<&str>,
) -> std::result::Result<Value, ApiError> {
    let expected = volume_signature(archive, false)?;
    let docker = crate::docker::connect()?;
    let rollback_name = format!("syscraft-rollback-{}", op.id);
    let exchange = if let Some(id) = overwrite_resource_id {
        if !cfg!(target_os = "linux") {
            return Err(ApiError::Validation);
        }
        let target = own(store, id, "volume").await?;
        {
            let journal = store.journal.lock().await;
            if journal
                .databases
                .keys()
                .any(|instance| component(instance, "database-storage") == id)
                || journal
                    .websites
                    .keys()
                    .any(|site| component(site, "files") == id)
                || journal
                    .websites
                    .values()
                    .any(|site| component(&site.server_id, "database-files") == id)
            {
                return Err(ApiError::Forbidden);
            }
        }
        let Some(root) = std::env::var_os("SYSCRAFT_VOLUME_ROOT").map(std::path::PathBuf::from)
        else {
            return Box::pin(restore_native_volume(
                store, op, session, archive, &target, name,
            ))
            .await;
        };
        if !root.is_absolute() || root.canonicalize().ok().as_ref() != Some(&root) {
            return Err(ApiError::Forbidden);
        }
        verify_detached_bind_volume(&docker, store, &target, &root, name).await?;
        Some((root, target))
    } else {
        None
    };
    let staging_name = if exchange.is_some() {
        &rollback_name
    } else {
        name
    };
    if let Some(root) = std::env::var_os("SYSCRAFT_VOLUME_ROOT") {
        match std::fs::symlink_metadata(std::path::PathBuf::from(root).join(staging_name)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Ok(_) => return Err(ApiError::Conflict),
            Err(_) => return Err(BackupError::Storage.into()),
        }
    }
    super::coordinator::stage(store, op, "creating_restore_volume", 40).await?;
    let volume = resource(
        store,
        op,
        &op.id,
        "restore-volume",
        Action::VolumeCreate {
            name: staging_name.into(),
        },
    )
    .await?;
    verify(&docker, &volume, store).await?;
    let mut container = helper(
        store,
        op,
        &op.id,
        "busybox:1.37.0",
        vec![],
        vec![Mount {
            resource_id: volume.resource_id.clone(),
            destination: "/restore".into(),
            read_only: false,
        }],
    )
    .await?;
    let result = verify_volume_archive(store, op, session, archive, &expected, &container).await;
    container.finish().await?;
    result?;
    if let Some((root, target)) = exchange {
        super::coordinator::stage(store, op, "exchanging_verified_volume", 85).await?;
        verify_detached_bind_volume(&docker, store, &target, &root, name).await?;
        verify_detached_bind_volume(&docker, store, &volume, &root, &rollback_name).await?;
        let checkpoint = super::models::VolumeExchange {
            original: volume_directory_identity(&root, name)?,
            restored: volume_directory_identity(&root, &rollback_name)?,
            verified_files: expected.len(),
        };
        {
            let mut journal = store.journal.lock().await;
            journal
                .backup_recovery
                .entry(op.id.clone())
                .or_default()
                .volume_exchange = Some(checkpoint.clone());
            store.save(&journal).await?;
        }
        exchange_volume_directories(&root, name, &rollback_name, &checkpoint)?;
        return Ok(json!({
            "verification":"restore_tested",
            "restored_resource_id":target.resource_id,
            "restored_docker_id":target.docker_id,
            "rollback_volume":rollback_name,
            "verified_files":expected.len(),
        }));
    }
    Ok(
        json!({"verification":"restore_tested","restored_resource_id":volume.resource_id,
        "restored_docker_id":volume.docker_id,"verified_files":expected.len()}),
    )
}

async fn verify_detached_native_volume(
    docker: &Docker,
    store: &Store,
    owned: &Owned,
    name: &str,
) -> std::result::Result<(), ApiError> {
    let actual = verify(docker, owned, store).await?;
    let mountpoint = actual["Mountpoint"].as_str().ok_or(ApiError::Forbidden)?;
    let path = Path::new(mountpoint);
    if owned.docker_id != name
        || actual["Driver"] != "local"
        || !(actual["Options"].is_null()
            || actual["Options"]
                .as_object()
                .is_some_and(|options| options.is_empty()))
        || !path.is_absolute()
        || path.file_name().and_then(|part| part.to_str()) != Some("_data")
    {
        return Err(ApiError::Forbidden);
    }
    verify_detached_volume(docker, name, path, None).await
}

async fn restore_native_volume(
    store: &Store,
    op: &Operation,
    session: &Session,
    archive: &Path,
    target: &Owned,
    name: &str,
) -> std::result::Result<Value, ApiError> {
    let docker = crate::docker::connect()?;
    verify_detached_native_volume(&docker, store, target, name).await?;
    let tested = Box::pin(test_volume(store, op, session, archive)).await?;
    let readback = session.workspace.join("volume-readback.tar");
    std::fs::remove_file(&readback).map_err(|_| BackupError::Storage)?;
    verify_detached_native_volume(&docker, store, target, name).await?;
    let raw = session.workspace.join("native-original-raw.tar");
    let original = session.workspace.join("native-original.tar");
    let mut reader = helper_for(
        store,
        op,
        &target.project_id,
        "busybox:1.37.0",
        vec![],
        vec![Mount {
            resource_id: target.resource_id.clone(),
            destination: "/source".into(),
            read_only: true,
        }],
        NATIVE_VOLUME_READER,
    )
    .await?;
    let maximum = session.limits.temporary_bytes.saturating_sub(
        std::fs::metadata(archive)
            .map_err(|_| BackupError::Storage)?
            .len(),
    ) / 3;
    let captured =
        docker_stream::archive(&docker, &reader.owned.docker_id, "/source", &raw, maximum).await;
    reader.finish().await?;
    captured?;
    normalize_archive(&raw, &original, maximum)?;
    std::fs::remove_file(&raw).map_err(|_| BackupError::Storage)?;
    let original_signature = volume_signature(&original, false)?;
    let rollback_name = format!("syscraft-rollback-{}", op.id);
    super::coordinator::stage(store, op, "creating_restore_volume", 70).await?;
    let rollback = resource(
        store,
        op,
        &op.id,
        "restore-volume",
        Action::VolumeCreate {
            name: rollback_name.clone(),
        },
    )
    .await?;
    verify_detached_native_volume(&docker, store, &rollback, &rollback_name).await?;
    let mut writer = helper_for(
        store,
        op,
        &op.id,
        "busybox:1.37.0",
        vec![],
        vec![Mount {
            resource_id: rollback.resource_id.clone(),
            destination: "/restore".into(),
            read_only: false,
        }],
        NATIVE_VOLUME_ROLLBACK_WRITER,
    )
    .await?;
    let copied =
        verify_volume_archive(store, op, session, &original, &original_signature, &writer).await;
    writer.finish().await?;
    copied?;
    std::fs::remove_file(&readback).map_err(|_| BackupError::Storage)?;
    std::fs::remove_file(&original).map_err(|_| BackupError::Storage)?;
    verify_detached_native_volume(&docker, store, target, name).await?;
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(op.id.clone())
            .or_default()
            .native_volume_copy_started = Some(rollback.resource_id);
        let receipt = journal
            .operations
            .get_mut(&op.id)
            .ok_or(ApiError::Internal)?;
        let result = receipt.result.get_or_insert_with(|| json!({"steps":[]}));
        result["rollback_volume"] = json!(rollback_name);
        store.save(&journal).await?;
    }
    super::coordinator::stage(store, op, "replacing_detached_volume_contents", 85).await?;
    let mut writer = helper_for(
        store,
        op,
        &target.project_id,
        "busybox:1.37.0",
        vec![],
        vec![Mount {
            resource_id: target.resource_id.clone(),
            destination: "/restore".into(),
            read_only: false,
        }],
        NATIVE_VOLUME_RESTORE_WRITER,
    )
    .await?;
    let expected = volume_signature(archive, false)?;
    let replaced = async {
        docker_stream::command_to_file(
            &docker,
            &writer.owned.docker_id,
            [
                "find",
                "/restore",
                "-mindepth",
                "1",
                "-maxdepth",
                "1",
                "-exec",
                "rm",
                "-rf",
                "--",
                "{}",
                "+",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
            vec![],
            None,
            None,
            1024,
        )
        .await?;
        verify_volume_archive(store, op, session, archive, &expected, &writer).await
    }
    .await;
    writer.finish().await?;
    replaced?;
    Ok(json!({
        "verification": "restore_tested",
        "restored_resource_id": target.resource_id,
        "restored_docker_id": target.docker_id,
        "rollback_volume": rollback_name,
        "verified_files": tested["verified_files"],
    }))
}

async fn verify_detached_bind_volume(
    docker: &Docker,
    store: &Store,
    volume: &Owned,
    root: &Path,
    name: &str,
) -> std::result::Result<(), ApiError> {
    let path = root.join(name);
    let actual = verify(docker, volume, store).await?;
    if volume.docker_id != name
        || actual["Driver"] != "local"
        || actual["Options"] != json!({"type":"none","o":"bind","device":path})
        || !std::fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_dir())
    {
        return Err(ApiError::Forbidden);
    }
    verify_detached_volume(docker, name, &path, actual["Mountpoint"].as_str()).await
}

async fn verify_detached_volume(
    docker: &Docker,
    name: &str,
    data_path: &Path,
    docker_mountpoint: Option<&str>,
) -> std::result::Result<(), ApiError> {
    let containers = docker
        .list_containers(Some(bollard::query_parameters::ListContainersOptions {
            all: true,
            ..Default::default()
        }))
        .await
        .map_err(crate::docker::docker_error)?;
    if containers.iter().any(|container| {
        container.mounts.as_ref().is_some_and(|mounts| {
            mounts.iter().any(|mount| {
                mount.name.as_deref() == Some(name)
                    || mount.source.as_deref().is_some_and(|source| {
                        let source = Path::new(source);
                        source.starts_with(data_path)
                            || docker_mountpoint
                                .filter(|mountpoint| !mountpoint.is_empty())
                                .is_some_and(|mountpoint| source.starts_with(mountpoint))
                    })
            })
        })
    }) {
        return Err(ApiError::Conflict);
    }
    Ok(())
}

fn volume_directory_identity(root: &Path, name: &str) -> super::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(root.join(name)).map_err(|_| BackupError::Storage)?;
    if !metadata.is_dir() {
        return Err(BackupError::Ownership);
    }
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(target_os = "linux")]
fn exchange_volume_directories(
    root: &Path,
    target: &str,
    staging: &str,
    checkpoint: &super::models::VolumeExchange,
) -> super::Result<()> {
    use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};
    let directory = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(root)
        .map_err(|_| BackupError::Storage)?;
    let original = volume_directory_identity(root, target)?;
    let restored = volume_directory_identity(root, staging)?;
    if original != checkpoint.original
        || restored != checkpoint.restored
        || original.0 != restored.0
        || original == restored
    {
        return Err(BackupError::Ownership);
    }
    let target_name = std::ffi::CString::new(target).map_err(|_| BackupError::Validation)?;
    let staging_name = std::ffi::CString::new(staging).map_err(|_| BackupError::Validation)?;
    let fd = directory.as_raw_fd();
    // Flush the verified staging data before exposing it under the target name.
    if unsafe { libc::syncfs(fd) } != 0 {
        return Err(BackupError::Storage);
    }
    // Both names are validated volume components relative to the opened storage root.
    let status = unsafe {
        libc::renameat2(
            fd,
            target_name.as_ptr(),
            fd,
            staging_name.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    };
    if status != 0 {
        return Err(BackupError::Storage);
    }
    directory.sync_all().map_err(|_| BackupError::Storage)?;
    if volume_directory_identity(root, target)? != restored
        || volume_directory_identity(root, staging)? != original
    {
        return Err(BackupError::Integrity);
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn exchange_volume_directories(
    _: &Path,
    _: &str,
    _: &str,
    _: &super::models::VolumeExchange,
) -> super::Result<()> {
    Err(BackupError::Validation)
}

async fn discard_interrupted_volume(
    store: &Store,
    op: &Operation,
    name: &str,
) -> std::result::Result<bool, ApiError> {
    let id = component(&op.id, "restore-volume");
    let owned = {
        let journal = store.journal.lock().await;
        let creating = journal
            .operations
            .get(&op.id)
            .and_then(|receipt| receipt.result.as_ref())
            .and_then(|result| result["steps"].as_array())
            .is_some_and(|steps| steps.iter().any(|step| step == "creating_restore_volume"));
        if !creating {
            return Ok(false);
        }
        journal.resources.get(&id).cloned()
    };
    let Some(owned) = owned else {
        return Ok(false);
    };
    if owned.resource_id != id
        || owned.kind != "volume"
        || owned.project_id != op.id
        || owned.server_identity != store.identity
        || owned.docker_id != name
    {
        return Err(ApiError::Forbidden);
    }
    let docker = crate::docker::connect()?;
    match verify(&docker, &owned, store).await {
        Ok(actual) => {
            if actual["Driver"] != "local"
                || !(actual["Options"].is_null()
                    || actual["Options"]
                        .as_object()
                        .is_some_and(|options| options.is_empty()))
            {
                return Ok(false);
            }
            crate::mutations::execute_internal(
                store,
                &crate::hosting::child(
                    op,
                    &op.id,
                    "restore-volume",
                    Action::VolumeDelete,
                    Some(owned.docker_id),
                ),
                false,
            )
            .await?;
        }
        Err(ApiError::NotFound) => {}
        Err(error) => return Err(error),
    }
    Ok(true)
}

pub(crate) async fn recover_volume_exchange(
    store: &Store,
    op: &Operation,
    spec: &super::coordinator::Spec,
) -> std::result::Result<Option<Value>, ApiError> {
    let super::coordinator::Request::RestoreVolume {
        name,
        overwrite_resource_id: Some(target_id),
        ..
    } = &spec.request
    else {
        return Ok(None);
    };
    spec.validate(op)?;
    let Some(recovery) = store
        .journal
        .lock()
        .await
        .backup_recovery
        .get(&op.id)
        .cloned()
    else {
        return Ok(None);
    };
    let Some(checkpoint) = recovery.volume_exchange else {
        return Ok(None);
    };
    if !recovery.helpers.is_empty()
        || !recovery.stopped.is_empty()
        || !recovery.readers.is_empty()
        || recovery.wordpress_maintenance.is_some()
    {
        return Err(ApiError::Conflict);
    }
    let root = std::env::var_os("SYSCRAFT_VOLUME_ROOT")
        .map(std::path::PathBuf::from)
        .ok_or(ApiError::Validation)?;
    if !root.is_absolute() || root.canonicalize().ok().as_ref() != Some(&root) {
        return Err(ApiError::Forbidden);
    }
    let rollback_name = format!("syscraft-rollback-{}", op.id);
    let target = own(store, target_id, "volume").await?;
    let rollback = own(store, &component(&op.id, "restore-volume"), "volume").await?;
    if rollback.project_id != op.id {
        return Err(ApiError::Forbidden);
    }
    let docker = crate::docker::connect()?;
    verify_detached_bind_volume(&docker, store, &target, &root, name).await?;
    verify_detached_bind_volume(&docker, store, &rollback, &root, &rollback_name).await?;
    if volume_directory_identity(&root, name)? != checkpoint.restored
        || volume_directory_identity(&root, &rollback_name)? != checkpoint.original
    {
        return Ok(None);
    }
    std::fs::File::open(&root)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| BackupError::Storage)?;
    if let Some(workspace) = recovery.workspace {
        super::repository::remove_recorded_workspace(&super::coordinator::root(), &workspace)?;
    }
    Ok(Some(json!({
        "verification":"restore_tested",
        "restored_resource_id":target.resource_id,
        "restored_docker_id":target.docker_id,
        "rollback_volume":rollback_name,
        "verified_files":checkpoint.verified_files,
    })))
}

pub(super) async fn test_volume(
    store: &Store,
    op: &Operation,
    session: &Session,
    archive: &Path,
) -> std::result::Result<Value, ApiError> {
    let expected = volume_signature(archive, false)?;
    super::coordinator::stage(store, op, "creating_isolated_test_environment", 40).await?;
    let mut container = helper(store, op, &op.id, "busybox:1.37.0", vec![], vec![]).await?;
    let outcome = async {
        docker_stream::command_to_file(
            &container.docker,
            &container.owned.docker_id,
            vec!["mkdir".into(), "/restore".into()],
            vec![],
            None,
            None,
            1024,
        )
        .await?;
        verify_volume_archive(store, op, session, archive, &expected, &container).await
    }
    .await;
    container.finish().await?;
    outcome?;
    Ok(json!({"verification":"restore_tested","verified_files":expected.len()}))
}

async fn verify_volume_archive(
    store: &Store,
    op: &Operation,
    session: &Session,
    archive: &Path,
    expected: &BTreeMap<std::path::PathBuf, VolumeEntry>,
    container: &Helper,
) -> std::result::Result<(), ApiError> {
    super::coordinator::stage(store, op, "extracting_volume_archive", 60).await?;
    docker_stream::upload_archive(
        &container.docker,
        &container.owned.docker_id,
        "/restore",
        archive,
    )
    .await?;
    let inspected = session.workspace.join("volume-readback.tar");
    docker_stream::archive(
        &container.docker,
        &container.owned.docker_id,
        "/restore",
        &inspected,
        session.limits.temporary_bytes.saturating_sub(
            std::fs::metadata(archive)
                .map_err(|_| BackupError::Storage)?
                .len(),
        ),
    )
    .await?;
    if expected != &volume_signature(&inspected, true)? {
        return Err(BackupError::Integrity.into());
    }
    Ok(())
}

type VolumeEntry = (u8, u32, u64, u64, Vec<u8>);

async fn prepare_maria_import(
    container: &Helper,
    hostname: &str,
    account: &str,
    password: &str,
    database: &str,
) -> std::result::Result<Vec<String>, ApiError> {
    let configuration =
        format!("[client]\nuser={account}\npassword={password}\nhost={hostname}\nprotocol=tcp\n");
    upload_secret(
        &container.docker,
        &container.owned.docker_id,
        configuration.as_bytes(),
    )
    .await?;
    Ok(vec![
        "mariadb".into(),
        "--defaults-extra-file=/run/syscraft-backup.cnf".into(),
        "--batch".into(),
        "--sandbox".into(),
        "--local-infile=0".into(),
        "--skip-reconnect".into(),
        format!("--database={database}"),
    ])
}

async fn verify_maria_objects(
    catalog: &mut Client,
    database: &Identifier,
    manifest: &Manifest,
) -> std::result::Result<(), ApiError> {
    if let Some(recorded) = manifest.metadata.get("maria_objects") {
        let expected: syscraft_database::models::MariaSchemaObjects =
            serde_json::from_value(recorded.clone()).map_err(|_| BackupError::Integrity)?;
        if catalog.maria_schema_objects(database).await? != expected {
            return Err(BackupError::Integrity.into());
        }
    }
    Ok(())
}

async fn scoped_maria_dump_file(
    source: std::path::PathBuf,
    output: std::path::PathBuf,
    limit: u64,
) -> super::Result<std::path::PathBuf> {
    let target = output.clone();
    tokio::task::spawn_blocking(move || {
        use std::{
            io::{BufReader, BufWriter, Write},
            os::unix::fs::OpenOptionsExt,
        };
        let input = std::fs::File::open(source).map_err(|_| BackupError::Storage)?;
        if input.metadata().map_err(|_| BackupError::Storage)?.len() > limit / 2 {
            return Err(BackupError::Limit);
        }
        let file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(output)
            .map_err(|_| BackupError::Storage)?;
        let mut writer = BufWriter::new(file);
        super::maria_dump::scope_definers(BufReader::new(input), &mut writer)?;
        writer.flush().map_err(|_| BackupError::Storage)
    })
    .await
    .map_err(|_| BackupError::Storage)??;
    Ok(target)
}

async fn scoped_maria_dump(
    session: &Session,
    directory: &Path,
) -> super::Result<std::path::PathBuf> {
    scoped_maria_dump_file(
        directory.join("database.sql"),
        session.workspace.join("database-scoped.sql"),
        session.limits.temporary_bytes,
    )
    .await
}

struct ScratchWorkspace(std::path::PathBuf);
impl Drop for ScratchWorkspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn transfer_wordpress_state(
    store: &Store,
    op: &Operation,
    source_site_id: &str,
    source_database: &DatabaseSource,
    target_site_id: &str,
    target_database: Option<&crate::database_websites::ManagedWebsiteDatabase>,
    target_db_password: &str,
    target_app: &Owned,
    copy_files: bool,
    copy_database: bool,
) -> std::result::Result<(), ApiError> {
    if source_site_id == target_site_id || (!copy_files && !copy_database) {
        return Err(ApiError::Validation);
    }
    let (source_site, source_backend_id, source_backend, target_site) = {
        let journal = store.journal.lock().await;
        let source_site = journal
            .websites
            .get(source_site_id)
            .cloned()
            .ok_or(ApiError::Forbidden)?;
        let source_backend_id = source_site
            .recovery_backend
            .clone()
            .unwrap_or_else(|| source_site_id.to_owned());
        let source_backend = journal
            .websites
            .get(&source_backend_id)
            .cloned()
            .ok_or(ApiError::Forbidden)?;
        let target_site = journal
            .websites
            .get(target_site_id)
            .cloned()
            .ok_or(ApiError::Forbidden)?;
        (source_site, source_backend_id, source_backend, target_site)
    };
    if source_site.deleted
        || source_backend.deleted
        || source_backend.restore_pending
        || target_site.deleted
        || source_backend.server_id != target_site.server_id
        || source_backend.runtime.r#type != "wordpress"
        || target_site.runtime.r#type != "wordpress"
    {
        return Err(ApiError::Forbidden);
    }
    if copy_database
        && source_backend.managed_database.as_ref().is_none_or(|b| {
            b.instance_id != source_database.instance_id
                || b.database_id != source_database.database_id
        })
    {
        return Err(ApiError::Forbidden);
    }

    let base_root = store
        .path
        .as_deref()
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .unwrap_or_else(std::env::temp_dir);
    let workspace = base_root.join("transfers").join(&op.id);
    private_directory(&workspace)?;
    let _cleanup = ScratchWorkspace(workspace.clone());
    let payload = workspace.join("payload");
    private_directory(&payload)?;
    let limits = super::models::Limits::default();
    let docker = crate::docker::connect()?;

    let source_app = own(
        store,
        &component(&source_backend_id, "wordpress"),
        "container",
    )
    .await?;
    let source_running = verify(&docker, &source_app, store).await?["State"]["Running"] == true;
    let source_marker = if source_running {
        let marker = super::models::WordpressMaintenance {
            application: source_app.clone(),
            timestamp: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| ApiError::Internal)?
                .as_secs(),
        };
        Box::pin(set_wordpress_backup_maintenance(store, op, &marker, true)).await?;
        Some(marker)
    } else {
        None
    };

    let capture_outcome: std::result::Result<(), ApiError> = async {
        if copy_files {
            let (mut guard, _) = Box::pin(capture_volume(
                store,
                op,
                limits.temporary_bytes,
                &component(&source_backend_id, "files"),
                true,
                &payload,
            ))
            .await?;
            let db_res = if copy_database {
                Box::pin(capture_database(
                    store,
                    op,
                    &limits,
                    source_database,
                    &payload,
                ))
                .await
                .map(|_| ())
            } else {
                Ok(())
            };
            guard.resume().await?;
            db_res?;
        } else if copy_database {
            Box::pin(capture_database(
                store,
                op,
                &limits,
                source_database,
                &payload,
            ))
            .await?;
        }
        Ok(())
    }
    .await;

    if let Some(marker) = &source_marker {
        let _ = Box::pin(set_wordpress_backup_maintenance(store, op, marker, false)).await;
    }
    capture_outcome?;

    let target_running = verify(&docker, target_app, store).await?["State"]["Running"] == true;
    let target_marker = if target_running {
        let marker = super::models::WordpressMaintenance {
            application: target_app.clone(),
            timestamp: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| ApiError::Internal)?
                .as_secs(),
        };
        Box::pin(set_wordpress_backup_maintenance(store, op, &marker, true)).await?;
        Some(marker)
    } else {
        None
    };

    let apply_outcome: std::result::Result<(), ApiError> = async {
        if copy_database {
            let binding = target_database.ok_or(ApiError::Validation)?;
            let import_file = scoped_maria_dump_file(
                payload.join("database.sql"),
                workspace.join("database-scoped.sql"),
                limits.temporary_bytes,
            )
            .await?;
            let (_, endpoint, actual) =
                target(&docker, store, &binding.instance_id, Engine::Mariadb).await?;
            let endpoint = endpoint.ok_or(ApiError::Conflict)?;
            let (database, account) = crate::hosting::database_names(target_site_id);
            let mut container = helper(
                store,
                op,
                &binding.instance_id,
                actual["Image"].as_str().ok_or(ApiError::Internal)?,
                vec![component(&binding.instance_id, "database-network")],
                vec![],
            )
            .await?;
            let imported = async {
                let hostname = crate::database_websites::hostname(binding);
                let command = prepare_maria_import(
                    &container,
                    &hostname,
                    &account,
                    target_db_password,
                    &database,
                )
                .await?;
                tokio::time::timeout(
                    std::time::Duration::from_secs(limits.timeout_seconds),
                    docker_stream::command_to_file(
                        &docker,
                        &container.owned.docker_id,
                        command,
                        vec![],
                        None,
                        Some(&import_file),
                        limits.temporary_bytes,
                    ),
                )
                .await
                .map_err(|_| BackupError::Timeout)??;
                Ok::<_, ApiError>(())
            }
            .await;
            container.finish().await?;
            imported?;
            let _ = tokio::fs::remove_file(&import_file).await;
            let tables = Client::verify_restored_database(
                Engine::Mariadb,
                &endpoint,
                &Identifier::new(Engine::Mariadb, &account)?,
                &Password::new(target_db_password.to_owned())?,
                &Identifier::new(Engine::Mariadb, &database)?,
            )
            .await?;
            if !["wp_options", "wp_posts", "wp_users"]
                .iter()
                .all(|table| tables.iter().any(|(name, _)| name == table))
            {
                return Err(BackupError::Integrity.into());
            }
        }

        if copy_files {
            let archive = payload.join("files.tar");
            let transfer = workspace.join("wordpress-transfer.tar");
            let source = archive.clone();
            let destination = transfer.clone();
            let expected =
                tokio::task::spawn_blocking(move || wordpress_archive(&source, &destination))
                    .await
                    .map_err(|_| BackupError::Storage)??;
            verify(&docker, target_app, store).await?;
            docker_stream::upload_archive(
                &docker,
                &target_app.docker_id,
                "/var/www/html",
                &transfer,
            )
            .await?;
            let inspected = workspace.join("wordpress-readback.tar");
            docker_stream::archive(
                &docker,
                &target_app.docker_id,
                "/var/www/html",
                &inspected,
                limits.temporary_bytes / 3,
            )
            .await?;
            let actual = tokio::task::spawn_blocking(move || volume_signature(&inspected, true))
                .await
                .map_err(|_| BackupError::Storage)??;
            if expected
                .iter()
                .any(|(path, entry)| actual.get(path) != Some(entry))
            {
                return Err(BackupError::Integrity.into());
            }
        }
        Ok(())
    }
    .await;

    if let Some(marker) = &target_marker {
        let _ = Box::pin(set_wordpress_backup_maintenance(store, op, marker, false)).await;
    }
    apply_outcome
}

pub(crate) async fn populate_wordpress(
    store: &Store,
    op: &Operation,
    spec: &crate::hosting::WebsiteSpec,
    session: &Session,
    directory: &Path,
    app: &Owned,
) -> std::result::Result<(), ApiError> {
    let import_file = scoped_maria_dump(session, directory).await?;
    let binding = spec.managed_database.as_ref().ok_or(ApiError::Validation)?;
    let manifest: Manifest = serde_json::from_slice(
        &tokio::fs::read(directory.join("manifest.json"))
            .await
            .map_err(|_| BackupError::Storage)?,
    )
    .map_err(|_| BackupError::Integrity)?;
    let docker = crate::docker::connect()?;
    let (_, endpoint, actual) =
        target(&docker, store, &binding.instance_id, Engine::Mariadb).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let (database, account) = crate::hosting::database_names(&op.resource_id);
    let mut container = helper(
        store,
        op,
        &binding.instance_id,
        actual["Image"].as_str().ok_or(ApiError::Internal)?,
        vec![component(&binding.instance_id, "database-network")],
        vec![],
    )
    .await?;
    let imported = async {
        let hostname = crate::database_websites::hostname(binding);
        let command = prepare_maria_import(
            &container,
            &hostname,
            &account,
            &spec.secrets.database_password,
            &database,
        )
        .await?;
        tokio::time::timeout(
            std::time::Duration::from_secs(session.limits.timeout_seconds),
            docker_stream::command_to_file(
                &docker,
                &container.owned.docker_id,
                command,
                vec![],
                None,
                Some(&import_file),
                session.limits.temporary_bytes,
            ),
        )
        .await
        .map_err(|_| BackupError::Timeout)??;
        Ok::<_, ApiError>(())
    }
    .await;
    container.finish().await?;
    imported?;
    let name = Identifier::new(Engine::Mariadb, &database)?;
    let mut catalog = Client::connect_database(
        Engine::Mariadb,
        &endpoint,
        &service_user(&binding.instance_id, false),
        &Password::new(binding.instance.admin_password.clone())?,
        &name,
    )
    .await?;
    verify_maria_objects(&mut catalog, &name, &manifest).await?;
    if !catalog
        .verify_disabled_events(&name, manifest.metadata["events"] == true)
        .await?
    {
        return Err(BackupError::Integrity.into());
    }
    tokio::fs::remove_file(&import_file)
        .await
        .map_err(|_| BackupError::Storage)?;
    let tables = Client::verify_restored_database(
        Engine::Mariadb,
        &endpoint,
        &Identifier::new(Engine::Mariadb, &account)?,
        &Password::new(spec.secrets.database_password.clone())?,
        &Identifier::new(Engine::Mariadb, &database)?,
    )
    .await?;
    if !["wp_options", "wp_posts", "wp_users"]
        .iter()
        .all(|table| tables.iter().any(|(name, _)| name == table))
    {
        return Err(BackupError::Integrity.into());
    }
    let archive = directory.join("files.tar");
    let transfer = session.workspace.join("wordpress-transfer.tar");
    let source = archive.clone();
    let destination = transfer.clone();
    let expected = tokio::task::spawn_blocking(move || wordpress_archive(&source, &destination))
        .await
        .map_err(|_| BackupError::Storage)??;
    verify(&docker, app, store).await?;
    docker_stream::upload_archive(&docker, &app.docker_id, "/var/www/html", &transfer).await?;
    let inspected = session.workspace.join("wordpress-readback.tar");
    docker_stream::archive(
        &docker,
        &app.docker_id,
        "/var/www/html",
        &inspected,
        session.limits.temporary_bytes.saturating_sub(
            [archive, transfer, directory.join("database.sql")]
                .iter()
                .try_fold(0_u64, |sum, path| {
                    Ok::<_, BackupError>(
                        sum.saturating_add(
                            std::fs::metadata(path)
                                .map_err(|_| BackupError::Storage)?
                                .len(),
                        ),
                    )
                })?,
        ),
    )
    .await?;
    let actual = tokio::task::spawn_blocking(move || volume_signature(&inspected, true))
        .await
        .map_err(|_| BackupError::Storage)??;
    if expected
        .iter()
        .any(|(path, entry)| actual.get(path) != Some(entry))
    {
        return Err(BackupError::Integrity.into());
    }
    Ok(())
}

fn wordpress_archive(
    source: &Path,
    destination: &Path,
) -> super::Result<BTreeMap<std::path::PathBuf, VolumeEntry>> {
    use std::os::unix::fs::OpenOptionsExt;
    let input = std::fs::File::open(source).map_err(|_| BackupError::Storage)?;
    let mut input = tar::Archive::new(input);
    let output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(destination)
        .map_err(|_| BackupError::Storage)?;
    let mut output = tar::Builder::new(output);
    for entry in input.entries().map_err(|_| BackupError::Integrity)? {
        let entry = entry.map_err(|_| BackupError::Integrity)?;
        let path = entry
            .path()
            .map_err(|_| BackupError::Integrity)?
            .into_owned();
        if path.starts_with("wp-config.php")
            || path.starts_with(".maintenance")
            || path == Path::new("wp-content/mu-plugins/syscraft-staging-safety.php")
        {
            continue;
        }
        let mut header = entry.header().clone();
        output
            .append_data(&mut header, path, entry)
            .map_err(|_| BackupError::Storage)?;
    }
    output
        .into_inner()
        .map_err(|_| BackupError::Storage)?
        .sync_all()
        .map_err(|_| BackupError::Storage)?;
    volume_signature(destination, false)
}

pub(super) fn verify_file_archive(path: &Path, wordpress: bool) -> super::Result<()> {
    let entries = volume_signature(path, false)?;
    if wordpress
        && [
            "wp-config.php",
            "wp-includes/version.php",
            "wp-admin/index.php",
        ]
        .iter()
        .any(|name| {
            entries
                .get(Path::new(name))
                .is_none_or(|entry| !tar::EntryType::new(entry.0).is_file())
        })
    {
        return Err(BackupError::Integrity);
    }
    Ok(())
}

fn volume_signature(
    path: &Path,
    wrapped: bool,
) -> super::Result<BTreeMap<std::path::PathBuf, VolumeEntry>> {
    use sha2::{Digest, Sha256};
    use std::{io::Read, path::Component};
    let input = std::fs::File::open(path).map_err(|_| BackupError::Storage)?;
    let mut archive = tar::Archive::new(input);
    let mut entries = BTreeMap::new();
    for entry in archive.entries().map_err(|_| BackupError::Integrity)? {
        let mut entry = entry.map_err(|_| BackupError::Integrity)?;
        let path = entry.path().map_err(|_| BackupError::Integrity)?;
        let path = path
            .components()
            .skip(usize::from(wrapped))
            .filter_map(|part| match part {
                Component::Normal(name) => Some(Ok(name)),
                Component::CurDir => None,
                _ => Some(Err(BackupError::Integrity)),
            })
            .collect::<super::Result<std::path::PathBuf>>()?;
        if path.as_os_str().is_empty() {
            if wrapped && entry.header().entry_type().is_dir() {
                continue;
            }
            return Err(BackupError::Integrity);
        }
        let header = entry.header();
        let kind = header.entry_type();
        let mode = header.mode().map_err(|_| BackupError::Integrity)?;
        let uid = header.uid().map_err(|_| BackupError::Integrity)?;
        let gid = header.gid().map_err(|_| BackupError::Integrity)?;
        if mode & 0o6000 != 0
            || uid > u32::MAX.into()
            || gid > u32::MAX.into()
            || entries.len() >= 100000
        {
            return Err(BackupError::Integrity);
        }
        let data = if kind.is_file() {
            let mut hash = Sha256::new();
            let mut buffer = [0_u8; 65536];
            loop {
                let count = entry
                    .read(&mut buffer)
                    .map_err(|_| BackupError::Integrity)?;
                if count == 0 {
                    break;
                }
                hash.update(&buffer[..count]);
            }
            hash.finalize().to_vec()
        } else if kind.is_symlink() {
            let link = entry
                .link_name()
                .map_err(|_| BackupError::Integrity)?
                .ok_or(BackupError::Integrity)?;
            if link
                .components()
                .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
            {
                return Err(BackupError::Integrity);
            }
            link.as_os_str().as_encoded_bytes().to_vec()
        } else if kind.is_dir() {
            vec![]
        } else {
            return Err(BackupError::Integrity);
        };
        if entries
            .insert(path, (kind.as_byte(), mode & 0o1777, uid, gid, data))
            .is_some()
        {
            return Err(BackupError::Integrity);
        }
    }
    if entries.keys().any(|path| {
        path.ancestors().skip(1).any(|ancestor| {
            entries
                .get(ancestor)
                .is_some_and(|metadata| !tar::EntryType::new(metadata.0).is_dir())
        })
    }) {
        return Err(BackupError::Integrity);
    }
    Ok(entries)
}

async fn remove_recorded_helpers(
    store: &Store,
    op: &Operation,
    docker: &Docker,
    helpers: &[Owned],
) -> std::result::Result<(), ApiError> {
    let role = format!("backup-{}", op.id.replace('-', ""));
    let target_project = if let Action::BackupOperation { spec } = &op.request
        && let super::coordinator::Request::RestoreVolume {
            overwrite_resource_id: Some(target),
            ..
        } = &spec.request
    {
        Some(own(store, target, "volume").await?.project_id)
    } else {
        None
    };
    for helper in helpers {
        let owner = own(store, &helper.resource_id, "container").await?;
        let standard = owner.resource_id == component(&owner.project_id, &role);
        let volume_step = target_project.as_deref().is_some_and(|target_project| {
            [
                (target_project, NATIVE_VOLUME_READER),
                (op.id.as_str(), NATIVE_VOLUME_ROLLBACK_WRITER),
                (target_project, NATIVE_VOLUME_RESTORE_WRITER),
            ]
            .into_iter()
            .any(|(project, suffix)| {
                owner.project_id == project
                    && owner.resource_id == component(project, &format!("{role}{suffix}"))
            })
        });
        if owner.docker_id != helper.docker_id || !(standard || volume_step) {
            return Err(ApiError::Forbidden);
        }
        match verify(docker, helper, store).await {
            Ok(_) => docker_stream::remove_helper(docker, &helper.docker_id).await?,
            Err(ApiError::NotFound) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub(crate) async fn cleanup_wordpress_restore(
    store: &Store,
    op: &Operation,
) -> std::result::Result<bool, ApiError> {
    let (recovery, staged) = {
        let journal = store.journal.lock().await;
        (
            journal
                .backup_recovery
                .get(&op.id)
                .cloned()
                .unwrap_or_default(),
            journal.websites.contains_key(&op.resource_id),
        )
    };
    if !recovery.stopped.is_empty() || !recovery.readers.is_empty() {
        return Err(ApiError::Forbidden);
    }
    if let Some(target) = &recovery.wordpress_exchange {
        let Action::WebsiteOperation { spec } = &op.request else {
            return Err(ApiError::Forbidden);
        };
        if spec
            .restore
            .as_ref()
            .and_then(|restore| restore.overwrite_site_id.as_ref())
            != Some(target)
        {
            return Err(ApiError::Forbidden);
        }
        let site = store
            .journal
            .lock()
            .await
            .websites
            .get(target)
            .cloned()
            .ok_or(ApiError::Forbidden)?;
        if site.server_id != spec.server_id || site.deleted {
            return Err(ApiError::Forbidden);
        }
        crate::proxy::edit_website_routes(
            store,
            &site.server_id,
            target,
            &site.hostnames,
            &site.route_policy(),
        )
        .await?;
    }
    if !recovery.helpers.is_empty() {
        let docker = crate::docker::connect()?;
        remove_recorded_helpers(store, op, &docker, &recovery.helpers).await?;
    }
    if let Some(workspace) = &recovery.workspace {
        super::repository::remove_recorded_workspace(&super::coordinator::root(), workspace)?;
    }
    let mut journal = store.journal.lock().await;
    journal.backup_recovery.remove(&op.id);
    store.save(&journal).await?;
    Ok(!staged)
}

pub async fn recover_interrupted(
    store: &Store,
    op: &Operation,
    spec: &super::coordinator::Spec,
) -> std::result::Result<bool, ApiError> {
    use super::coordinator::Request;
    spec.validate(op)?;
    let recovery = store
        .journal
        .lock()
        .await
        .backup_recovery
        .get(&op.id)
        .cloned()
        .unwrap_or_default();
    if let Some(workspace) = &recovery.workspace {
        super::repository::remove_recorded_workspace(&super::coordinator::root(), workspace)?;
    }
    if !recovery.helpers.is_empty()
        || !recovery.stopped.is_empty()
        || !recovery.readers.is_empty()
        || recovery.wordpress_maintenance.is_some()
    {
        let docker = crate::docker::connect()?;
        remove_recorded_helpers(store, op, &docker, &recovery.helpers).await?;
        let mut guard = Quiesced {
            operation_id: op.id.clone(),
            store: store.clone(),
            docker: docker.clone(),
            containers: recovery.stopped,
        };
        guard.resume().await?;
        if let Some(marker) = &recovery.wordpress_maintenance {
            let Request::Backup {
                source: Source::Website { website_id, .. },
                ..
            } = &spec.request
            else {
                return Err(ApiError::Forbidden);
            };
            {
                let journal = store.journal.lock().await;
                let site = journal
                    .websites
                    .get(website_id)
                    .ok_or(ApiError::Forbidden)?;
                let backend = site.recovery_backend.as_deref().unwrap_or(website_id);
                if marker.application.project_id != backend {
                    return Err(ApiError::Forbidden);
                }
            }
            Box::pin(set_wordpress_backup_maintenance(store, op, marker, false)).await?;
        }
        if !recovery.readers.is_empty() {
            let source = match &spec.request {
                Request::Backup {
                    source: Source::Database { database } | Source::Website { database, .. },
                    ..
                } => database,
                _ => return Err(ApiError::Conflict),
            };
            let record = store
                .journal
                .lock()
                .await
                .databases
                .get(&source.instance_id)
                .cloned()
                .ok_or(ApiError::Forbidden)?;
            let engine = record.configuration.engine;
            let name = Identifier::new(
                engine,
                record
                    .databases
                    .get(&source.database_id)
                    .ok_or(ApiError::Forbidden)?,
            )?;
            let owner = record
                .owners
                .get(&source.database_id)
                .and_then(|id| record.users.get(id))
                .and_then(|value| value.split_once('@'))
                .map(|(name, _)| Identifier::new(engine, name))
                .transpose()?;
            let (_, endpoint, _) = target(&docker, store, &source.instance_id, engine).await?;
            let endpoint = endpoint.ok_or(ApiError::Conflict)?;
            let admin_user = service_user(&source.instance_id, false);
            let admin_password = Password::new(source.admin_password.0.clone())?;
            let mut admin =
                Client::connect(engine, &endpoint, &admin_user, &admin_password).await?;
            for (reader, (instance_id, database_id)) in recovery.readers {
                if instance_id != source.instance_id
                    || database_id != source.database_id
                    || reader != format!("backup_{}", op.id.replace('-', ""))
                {
                    return Err(ApiError::Forbidden);
                }
                let reader = Identifier::new(engine, &reader)?;
                let account_host = (engine == Engine::Mariadb).then_some("%");
                if admin.user_exists(&reader, account_host).await? {
                    let mut scoped = Client::connect_database(
                        engine,
                        &endpoint,
                        &admin_user,
                        &admin_password,
                        &name,
                    )
                    .await?;
                    scoped
                        .revoke_backup_reader(&name, &reader, owner.as_ref())
                        .await?;
                    admin.delete_user(&reader, account_host, true).await?;
                }
            }
        }
    }
    let safe = match &spec.request {
        Request::Backup {
            source,
            policy_id,
            run_id,
            ..
        } => {
            let session = Session::open(
                &super::coordinator::root(),
                &store.identity,
                spec.repository.clone(),
                spec.limits.clone(),
                false,
            )?;
            let tags = [
                format!("syscraft-repository:{}", spec.repository.id),
                format!("syscraft-resource:{}", source.resource_id()),
                format!("syscraft-policy:{policy_id}"),
                format!("syscraft-run:{run_id}"),
            ];
            !session
                .snapshots()
                .await?
                .iter()
                .any(|snapshot| tags.iter().all(|tag| snapshot.tags.contains(tag)))
        }
        Request::RestoreDatabase { .. } if recovery.maria_exchange.is_some() => false,
        Request::RestoreDatabase { target, .. } => {
            Box::pin(discard_interrupted_database(store, op, target)).await?
        }
        Request::RestoreVolume {
            name,
            overwrite_resource_id: None,
            ..
        } => Box::pin(discard_interrupted_volume(store, op, name)).await?,
        Request::RestoreVolume {
            overwrite_resource_id: Some(_),
            ..
        } => {
            let journal = store.journal.lock().await;
            !journal
                .resources
                .contains_key(&component(&op.id, "restore-volume"))
                && !journal
                    .operations
                    .get(&op.id)
                    .and_then(|receipt| receipt.result.as_ref())
                    .and_then(|result| result["steps"].as_array())
                    .is_some_and(|steps| steps.iter().any(|step| step == "creating_restore_volume"))
        }
        Request::VerifyFiles { .. }
        | Request::TestVolume { .. }
        | Request::Stats
        | Request::Inspect
        | Request::Check { .. }
        | Request::RetentionPreview { .. } => true,
        _ => false,
    };
    let mut journal = store.journal.lock().await;
    if recovery.volume_exchange.is_none()
        && recovery.native_volume_copy_started.is_none()
        && recovery.maria_exchange.is_none()
    {
        journal.backup_recovery.remove(&op.id);
    }
    store.save(&journal).await?;
    Ok(safe)
}

#[cfg(test)]
mod recovery_tests {
    use super::*;

    #[test]
    fn wordpress_maintenance_cleanup_preserves_other_markers() {
        let directory =
            std::env::temp_dir().join(format!("syscraft-maintenance-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join(".maintenance");
        let marker = "<?php $upgrading = 123; /* backup fixture */";
        let run = |script: &str| {
            std::process::Command::new("sh")
                .args(["-ec", script, "syscraft"])
                .arg(&path)
                .arg(marker)
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(run(CREATE_WORDPRESS_MAINTENANCE));
        assert!(!run(CREATE_WORDPRESS_MAINTENANCE));
        assert!(run(CLEAR_WORDPRESS_MAINTENANCE));
        assert!(!path.exists());
        std::fs::write(&path, format!("{marker}\n")).unwrap();
        assert!(run(CLEAR_WORDPRESS_MAINTENANCE));
        assert!(path.exists());
        let unrelated = directory.join("unrelated");
        std::fs::write(&unrelated, marker).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(&unrelated, &path).unwrap();
        assert!(run(CLEAR_WORDPRESS_MAINTENANCE));
        assert!(path.is_symlink() && unrelated.exists());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn verified_exchange_moves_contents_and_preserves_original() {
        let root = std::env::temp_dir().join(format!("syscraft-exchange-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("target")).unwrap();
        std::fs::create_dir(root.join("staged")).unwrap();
        std::fs::write(root.join("target/original"), b"keep").unwrap();
        std::fs::write(root.join("staged/restored"), b"restore").unwrap();
        let checkpoint = super::super::models::VolumeExchange {
            original: volume_directory_identity(&root, "target").unwrap(),
            restored: volume_directory_identity(&root, "staged").unwrap(),
            verified_files: 1,
        };
        exchange_volume_directories(&root, "target", "staged", &checkpoint).unwrap();
        assert_eq!(
            std::fs::read(root.join("target/restored")).unwrap(),
            b"restore"
        );
        assert_eq!(
            std::fs::read(root.join("staged/original")).unwrap(),
            b"keep"
        );
        std::os::unix::fs::symlink(root.join("staged"), root.join("alias")).unwrap();
        assert!(exchange_volume_directories(&root, "target", "alias", &checkpoint).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn completed_quiesce_drops_without_starting_cleanup() {
        let store = Store::new("fixture-token".into(), "fixture-agent".into());
        let path =
            std::env::temp_dir().join(format!("syscraft-quiesce-{}.sock", uuid::Uuid::new_v4()));
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let docker =
            Docker::connect_with_socket(path.to_str().unwrap(), 1, bollard::API_DEFAULT_VERSION)
                .unwrap();
        drop(Quiesced {
            operation_id: "fixture".into(),
            store,
            docker,
            containers: vec![],
        });
        drop(listener);
        std::fs::remove_file(path).unwrap();
    }
}
