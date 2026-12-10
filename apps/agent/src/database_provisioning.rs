//! Native logical operations. Journal identity is required in addition to every signed capability.
use crate::{
    databases::{InstanceSpec, service_user},
    error::ApiError,
    operations::{Action, Operation, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use syscraft_database::{
    client::{Client, Target},
    credentials::Password,
    models::{Engine, Permissions},
    validation::{Identifier, account_host},
};
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LogicalOperation {
    DetachWebsite {
        database_id: String,
        website_id: String,
    },
    Associate {
        database_id: String,
        container_id: String,
        detach: bool,
    },
    CreateUser {
        id: String,
        username: String,
        host: Option<String>,
        acknowledge_wildcard: bool,
        password: String,
    },
    RotatePassword {
        id: String,
        username: String,
        host: Option<String>,
        acknowledge_wildcard: bool,
        password: String,
        #[serde(default)]
        website: Option<Box<crate::hosting::WebsiteSpec>>,
    },
    DeleteUser {
        id: String,
        username: String,
        host: Option<String>,
        acknowledge_wildcard: bool,
    },
    CreateDatabase {
        id: String,
        name: String,
        owner_id: Option<String>,
    },
    DeleteDatabase {
        id: String,
        name: String,
        acknowledge_no_backup: bool,
    },
    Permissions {
        database_id: String,
        user_id: String,
        policy: Permissions,
    },
}
impl LogicalOperation {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::DetachWebsite { .. } => "detach_website",
            Self::Associate { .. } => "associate",
            Self::CreateUser { .. } => "create_user",
            Self::RotatePassword { .. } => "rotate_password",
            Self::DeleteUser { .. } => "delete_user",
            Self::CreateDatabase { .. } => "create_database",
            Self::DeleteDatabase { .. } => "delete_database",
            Self::Permissions { .. } => "permissions",
        }
    }
    pub fn validate(&self, engine: Engine) -> Result<(), ApiError> {
        let valid_id = |s: &str| {
            uuid::Uuid::parse_str(s)
                .map(|_| ())
                .map_err(|_| ApiError::Validation)
        };
        match self {
            Self::DetachWebsite {
                database_id,
                website_id,
            } => {
                valid_id(database_id)?;
                valid_id(website_id)?;
            }
            Self::Associate {
                database_id,
                container_id,
                ..
            } => {
                valid_id(database_id)?;
                valid_id(container_id)?;
            }
            Self::CreateUser {
                id,
                username,
                host,
                acknowledge_wildcard,
                password,
            }
            | Self::RotatePassword {
                id,
                username,
                host,
                acknowledge_wildcard,
                password,
                ..
            } => {
                valid_id(id)?;
                Identifier::new(engine, username)?;
                validate_host(engine, host.as_deref(), *acknowledge_wildcard)?;
                if password.len() != 64
                    || !password
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                {
                    return Err(ApiError::Validation);
                }
            }
            Self::DeleteUser {
                id,
                username,
                host,
                acknowledge_wildcard,
            } => {
                valid_id(id)?;
                Identifier::new(engine, username)?;
                validate_host(engine, host.as_deref(), *acknowledge_wildcard)?;
            }
            Self::CreateDatabase { id, name, owner_id } => {
                valid_id(id)?;
                Identifier::new(engine, name)?;
                if let Some(owner) = owner_id {
                    valid_id(owner)?;
                }
                if (engine == Engine::Postgres) != owner_id.is_some() {
                    return Err(ApiError::Validation);
                }
            }
            Self::DeleteDatabase {
                id,
                name,
                acknowledge_no_backup,
            } => {
                valid_id(id)?;
                Identifier::new(engine, name)?;
                if !acknowledge_no_backup {
                    return Err(ApiError::Validation);
                }
            }
            Self::Permissions {
                database_id,
                user_id,
                policy,
            } => {
                valid_id(database_id)?;
                valid_id(user_id)?;
                policy.validate()?;
                if !matches!(
                    (engine, policy),
                    (Engine::Mariadb, Permissions::Mariadb { .. })
                        | (Engine::Postgres, Permissions::Postgres { .. })
                ) {
                    return Err(ApiError::Validation);
                }
            }
        }
        Ok(())
    }
}
fn validate_host(engine: Engine, host: Option<&str>, acknowledge: bool) -> Result<(), ApiError> {
    match (engine, host) {
        (Engine::Mariadb, Some(host)) => Ok(account_host(host, acknowledge)?),
        (Engine::Postgres, None) if !acknowledge => Ok(()),
        _ => Err(ApiError::Validation),
    }
}
fn user_identity(username: &str, host: Option<&str>) -> String {
    format!("{username}@{}", host.unwrap_or_default())
}
pub async fn execute(
    store: &Store,
    op: &Operation,
    spec: &InstanceSpec,
    target: &Target,
    mutation: &LogicalOperation,
) -> Result<(), ApiError> {
    let engine = spec.configuration.engine;
    mutation.validate(engine)?;
    let record = store
        .journal
        .lock()
        .await
        .databases
        .get(&op.resource_id)
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    if !record.initialized || record.deleted {
        return Err(ApiError::Forbidden);
    }
    let admin = Password::new(spec.admin_password.clone())?;
    let username = service_user(&op.resource_id, false);
    let mut client = Client::connect(engine, target, &username, &admin).await?;
    match mutation {
        LogicalOperation::DetachWebsite {
            database_id,
            website_id,
        } => {
            if record.associations.get(website_id) != Some(database_id) {
                return Err(ApiError::Forbidden);
            }
            let mut journal = store.journal.lock().await;
            let site = journal
                .websites
                .get(website_id)
                .ok_or(ApiError::Forbidden)?;
            if !site.deleted
                || site.managed_database.as_ref().is_none_or(|b| {
                    b.instance_id != op.resource_id || b.database_id != *database_id
                })
            {
                return Err(ApiError::Conflict);
            }
            journal
                .databases
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?
                .associations
                .remove(website_id);
            store.save(&journal).await?;
        }
        LogicalOperation::Associate {
            database_id,
            container_id,
            detach,
        } => {
            if !record.databases.contains_key(database_id) {
                return Err(ApiError::Forbidden);
            }
            let docker = crate::docker::connect()?;
            let network = crate::mutations::own(
                store,
                &crate::hosting::component(&op.resource_id, "database-network"),
                "network",
            )
            .await?;
            let container = crate::mutations::own(store, container_id, "container").await?;
            if container.project_id == op.resource_id {
                return Err(ApiError::Forbidden);
            }
            crate::mutations::verify(&docker, &network, store).await?;
            let actual = crate::mutations::verify(&docker, &container, store).await;
            let association_key = format!("container:{container_id}");
            if let Some(existing) = record.associations.get(&association_key)
                && existing != database_id
            {
                return Err(ApiError::Conflict);
            }
            if *detach {
                if record.associations.get(&association_key) != Some(database_id) {
                    return Err(ApiError::Forbidden);
                }
                match actual {
                    Ok(actual) => {
                        if actual["NetworkSettings"]["Networks"]
                            .as_object()
                            .is_some_and(|n| {
                                n.values().any(|v| v["NetworkID"] == network.docker_id)
                            })
                        {
                            docker.disconnect_network(&network.docker_id,crate::mutations::model(serde_json::json!({"Container":container.docker_id,"Force":false}))?).await.map_err(crate::docker::docker_error)?;
                        }
                    }
                    Err(ApiError::NotFound) => {}
                    Err(e) => return Err(e),
                }
            } else {
                let actual = actual?;
                if !actual["NetworkSettings"]["Networks"]
                    .as_object()
                    .is_some_and(|n| n.values().any(|v| v["NetworkID"] == network.docker_id))
                {
                    docker
                        .connect_network(
                            &network.docker_id,
                            crate::mutations::model(
                                serde_json::json!({"Container":container.docker_id}),
                            )?,
                        )
                        .await
                        .map_err(crate::docker::docker_error)?;
                }
            }
            let mut journal = store.journal.lock().await;
            let entry = journal
                .databases
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?;
            if *detach {
                entry.associations.remove(&association_key);
            } else {
                entry
                    .associations
                    .insert(association_key, database_id.clone());
            }
            store.save(&journal).await?;
        }
        LogicalOperation::CreateUser {
            id,
            username,
            host,
            acknowledge_wildcard,
            password,
        } => {
            if record.users.contains_key(id)
                || record
                    .users
                    .values()
                    .any(|v| v == &user_identity(username, host.as_deref()))
            {
                return Err(ApiError::Conflict);
            }
            let user = Identifier::new(engine, username)?;
            if client.user_exists(&user, host.as_deref()).await? {
                return Err(ApiError::Forbidden);
            }
            client
                .create_user(
                    &user,
                    host.as_deref(),
                    *acknowledge_wildcard,
                    &Password::new(password.clone())?,
                )
                .await?;
            let mut journal = store.journal.lock().await;
            journal
                .databases
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?
                .users
                .insert(id.clone(), user_identity(username, host.as_deref()));
            store.save(&journal).await?;
        }
        LogicalOperation::RotatePassword {
            id,
            username,
            host,
            acknowledge_wildcard,
            ..
        }
        | LogicalOperation::DeleteUser {
            id,
            username,
            host,
            acknowledge_wildcard,
        } => {
            if record.users.get(id) != Some(&user_identity(username, host.as_deref())) {
                return Err(ApiError::Forbidden);
            }
            let user = Identifier::new(engine, username)?;
            if let LogicalOperation::RotatePassword { password, .. } = mutation {
                if let LogicalOperation::RotatePassword {
                    website: Some(website),
                    ..
                } = mutation
                {
                    let binding = website
                        .managed_database
                        .as_ref()
                        .ok_or(ApiError::Forbidden)?;
                    if binding.instance_id != op.resource_id
                        || binding.user_id != *id
                        || website.secrets.database_password != *password
                        || website.command != "configure"
                        || !website.acknowledge_no_backup
                    {
                        return Err(ApiError::Forbidden);
                    }
                    let mut site_op = op.clone();
                    site_op.resource_id = record
                        .associations
                        .iter()
                        .find(|(_, database)| **database == binding.database_id)
                        .map(|(site, _)| site.clone())
                        .ok_or(ApiError::Forbidden)?;
                    site_op.project_id = site_op.resource_id.clone();
                    website.validate(&site_op)?;
                    client
                        .rotate_password(
                            &user,
                            host.as_deref(),
                            *acknowledge_wildcard,
                            &Password::new(password.clone())?,
                        )
                        .await?;

                    let database = Identifier::new(
                        engine,
                        record
                            .databases
                            .get(&binding.database_id)
                            .ok_or(ApiError::Forbidden)?,
                    )?;
                    Client::verify_password(
                        engine,
                        target,
                        &user,
                        &Password::new(password.clone())?,
                        Some(&database),
                    )
                    .await?;
                    Box::pin(crate::hosting::execute(store, &site_op, website)).await?;
                } else {
                    client
                        .rotate_password(
                            &user,
                            host.as_deref(),
                            *acknowledge_wildcard,
                            &Password::new(password.clone())?,
                        )
                        .await?;
                }
            } else {
                if record.owners.values().any(|v| v == id)
                    || record
                        .grants
                        .keys()
                        .any(|key| key.ends_with(&format!(":{id}")))
                {
                    return Err(ApiError::Conflict);
                }
                client
                    .delete_user(&user, host.as_deref(), *acknowledge_wildcard)
                    .await?;
                let mut journal = store.journal.lock().await;
                journal
                    .databases
                    .get_mut(&op.resource_id)
                    .ok_or(ApiError::Internal)?
                    .users
                    .remove(id);
                store.save(&journal).await?;
            }
        }
        LogicalOperation::CreateDatabase { id, name, owner_id } => {
            if record.databases.contains_key(id) || record.databases.values().any(|v| v == name) {
                return Err(ApiError::Conflict);
            }
            let name = Identifier::new(engine, name)?;
            if client.database_exists(&name).await? {
                return Err(ApiError::Forbidden);
            }
            let owner = owner_id
                .as_ref()
                .map(|id| {
                    record
                        .users
                        .get(id)
                        .ok_or(ApiError::Forbidden)
                        .and_then(|v| {
                            Identifier::new(engine, v.split('@').next().ok_or(ApiError::Forbidden)?)
                                .map_err(ApiError::from)
                        })
                })
                .transpose()?;
            client.create_database(&name, owner.as_ref()).await?;
            if let Some(owner) = &owner {
                let mut session =
                    Client::connect_database(engine, target, &username, &admin, &name).await?;
                session
                    .postgres_permissions(
                        &name,
                        owner,
                        owner,
                        &Permissions::preset(
                            engine,
                            syscraft_database::models::PermissionPreset::ApplicationOwner,
                        ),
                    )
                    .await?;
            }
            let mut journal = store.journal.lock().await;
            let entry = journal
                .databases
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?;
            entry.databases.insert(id.clone(), name.as_str().into());
            if let Some(owner) = owner_id {
                entry.owners.insert(id.clone(), owner.clone());
                entry.grants.insert(
                    format!("{id}:{owner}"),
                    Permissions::preset(
                        engine,
                        syscraft_database::models::PermissionPreset::ApplicationOwner,
                    ),
                );
            }
            store.save(&journal).await?;
        }
        LogicalOperation::DeleteDatabase { id, name, .. } => {
            if record.databases.get(id) != Some(name) {
                return Err(ApiError::Forbidden);
            }
            // Application links are recorded agent-side too, independently of control-plane checks.
            if record.associations.values().any(|v| v == id) {
                return Err(ApiError::Conflict);
            }
            client
                .delete_database(&Identifier::new(engine, name)?)
                .await?;
            let mut journal = store.journal.lock().await;
            let entry = journal
                .databases
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?;
            entry.databases.remove(id);
            entry.owners.remove(id);
            entry
                .grants
                .retain(|key, _| !key.starts_with(&format!("{id}:")));
            store.save(&journal).await?;
        }
        LogicalOperation::Permissions {
            database_id,
            user_id,
            policy,
        } => {
            let name = Identifier::new(
                engine,
                record
                    .databases
                    .get(database_id)
                    .ok_or(ApiError::Forbidden)?,
            )?;
            let identity = record.users.get(user_id).ok_or(ApiError::Forbidden)?;
            let (user, host) = identity.split_once('@').ok_or(ApiError::Internal)?;
            let user = Identifier::new(engine, user)?;
            match engine {
                Engine::Mariadb => {
                    client
                        .maria_permissions(&name, &user, host, host == "%", policy)
                        .await?
                }
                Engine::Postgres => {
                    let owner_id = record.owners.get(database_id).ok_or(ApiError::Forbidden)?;
                    let owner = Identifier::new(
                        engine,
                        record
                            .users
                            .get(owner_id)
                            .and_then(|v| v.split('@').next())
                            .ok_or(ApiError::Forbidden)?,
                    )?;
                    let mut session =
                        Client::connect_database(engine, target, &username, &admin, &name).await?;
                    session
                        .postgres_permissions(&name, &owner, &user, policy)
                        .await?;
                }
            }
            let mut journal = store.journal.lock().await;
            let entry = journal
                .databases
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?;
            let key = format!("{database_id}:{user_id}");
            if policy.is_empty() {
                entry.grants.remove(&key);
            } else {
                entry.grants.insert(key, policy.clone());
            }
            store.save(&journal).await?;
        }
    }
    let mut journal = store.journal.lock().await;
    // Restore workflows use the same operation ID for internal provisioning.
    // Only standalone database requests own this receipt result.
    if matches!(&op.request, Action::DatabaseOperation { .. })
        && let Some(receipt) = journal.operations.get_mut(&op.id)
    {
        receipt.result = Some(json!({"logical_operation":true,"state":"ready"}));
    }
    store.save(&journal).await
}
