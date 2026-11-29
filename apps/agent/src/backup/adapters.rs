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
    let docker = crate::docker::connect()?;
    let role = format!("backup-{}", op.id.replace('-', ""));
    let mut configuration = config(
        format!("syscraft-backup-{}", op.id.replace('-', "")),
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
    async fn resume(&mut self) -> std::result::Result<(), ApiError> {
        while let Some(container) = self.containers.last() {
            verify(&self.docker, container, &self.store).await?;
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
        let mut pending = Self {
            operation_id: self.operation_id.clone(),
            store: self.store.clone(),
            docker: self.docker.clone(),
            containers: std::mem::take(&mut self.containers),
        };
        if pending.containers.is_empty() {
            return;
        }
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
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
                journal
                    .backup_recovery
                    .entry(op.id.clone())
                    .or_default()
                    .stopped
                    .push(owned.clone());
                store.save(&journal).await?;
            }
            docker
                .stop_container(
                    &id,
                    Some(StopContainerOptions {
                        t: Some(30),
                        ..Default::default()
                    }),
                )
                .await
                .map_err(crate::docker::docker_error)?;
            guard.containers.push(owned);
        }
    }
    Ok((guard, selected))
}
async fn capture_volume(
    store: &Store,
    op: &Operation,
    session: &Session,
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
    let mut temporary = None;
    let (container, path) = if let Some(source) = selected {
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
    let raw = payload.join("files.raw.tar");
    let maximum = session.limits.temporary_bytes / 3;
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
    session: &Session,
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
  let bytes=docker_stream::command_to_file(&docker,&h.owned.docker_id,argv,env,Some(&output),None,session.limits.temporary_bytes/3).await?;
  h.finish().await?;
  Ok::<_,ApiError>((json!({"engine":engine,"engine_version":version,"database_name":name.as_str(),"routines":routines,"events":events,"dump_format":if engine==Engine::Postgres{"postgres_custom"}else{"mariadb_sql"}}),bytes))
 }.await;
    cleanup.cleanup().await?;
    result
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
            let (meta, bytes) = capture_database(store, op, session, database, &payload).await?;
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
            let site = store
                .journal
                .lock()
                .await
                .websites
                .get(website_id)
                .cloned()
                .ok_or(ApiError::Forbidden)?;
            if site.deleted
                || site.managed_database.as_ref().is_none_or(|b| {
                    b.instance_id != database.instance_id || b.database_id != database.database_id
                })
            {
                return Err(ApiError::Forbidden);
            }
            let (mut guard, volume_bytes) = capture_volume(
                store,
                op,
                session,
                &component(website_id, "files"),
                consistency == "offline",
                &payload,
            )
            .await?;
            let (mut meta, db_bytes) =
                capture_database(store, op, session, database, &payload).await?;
            guard.resume().await?;
            meta["website"] = json!({"runtime":site.runtime,"hostnames":site.hostnames});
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
                session,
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
        let mut instance_op = op.clone();
        instance_op.resource_id = self.instance_id.clone();
        instance_op.project_id = self.instance_id.clone();
        self.instance.validate(&instance_op)
    }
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
        || (engine == Engine::Mariadb
            && (manifest.metadata["events"] != false || manifest.metadata["routines"] != false))
    {
        return Err(BackupError::Integrity.into());
    }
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
            let (argv, environment, filename) = if maria {
                let config = format!(
                    "[client]\nuser={account}\npassword={}\nhost={hostname}\nprotocol=tcp\n",
                    target_spec.password.0
                );
                upload_secret(&docker, &container.owned.docker_id, config.as_bytes()).await?;
                (
                    vec![
                        "mariadb".into(),
                        "--defaults-extra-file=/run/syscraft-backup.cnf".into(),
                        "--batch".into(),
                        "--sandbox".into(),
                        "--local-infile=0".into(),
                        "--skip-reconnect".into(),
                        format!("--database={}", target_spec.name),
                    ],
                    vec![],
                    "database.sql",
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
                    "database.dump",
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
                    Some(&directory.join(filename)),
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
    result
}
