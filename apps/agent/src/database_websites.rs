//! New WordPress installations use the native managed database service. Legacy sites stay untouched.
use crate::{
    database_provisioning::{self, LogicalOperation},
    databases::{InstanceSpec, service_user, target},
    docker::connect,
    error::ApiError,
    hosting::{component, label_name},
    mutations::own,
    operations::{Operation, Store},
};
use serde::{Deserialize, Serialize};
use syscraft_database::{
    client::Client,
    credentials::Password,
    models::{Engine, PermissionPreset, Permissions},
};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedWebsiteDatabase {
    pub instance_id: String,
    pub database_id: String,
    pub user_id: String,
    pub instance: InstanceSpec,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WebsiteDatabaseReference {
    pub instance_id: String,
    pub database_id: String,
    pub user_id: String,
}
impl ManagedWebsiteDatabase {
    pub fn reference(&self) -> WebsiteDatabaseReference {
        WebsiteDatabaseReference {
            instance_id: self.instance_id.clone(),
            database_id: self.database_id.clone(),
            user_id: self.user_id.clone(),
        }
    }
    pub fn validate(&self, site: &str) -> Result<(), ApiError> {
        for id in [&self.instance_id, &self.database_id, &self.user_id] {
            uuid::Uuid::parse_str(id).map_err(|_| ApiError::Validation)?;
        }
        if self.database_id != component(site, "database")
            || self.user_id != component(site, "database-user")
            || self.instance.configuration.engine != Engine::Mariadb
            || self.instance.command != "inspect"
            || self.instance.bootstrap_password.is_some()
            || self.instance.mutation.is_some()
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
}
pub async fn prepare(
    store: &Store,
    op: &Operation,
    binding: &ManagedWebsiteDatabase,
    password: &str,
) -> Result<crate::operations::Owned, ApiError> {
    binding.validate(&op.resource_id)?;
    let mut instance_op = op.clone();
    instance_op.resource_id = binding.instance_id.clone();
    instance_op.project_id = binding.instance_id.clone();
    binding.instance.validate(&instance_op)?;
    let docker = connect()?;
    let (_, endpoint, _) = target(&docker, store, &binding.instance_id, Engine::Mariadb).await?;
    let endpoint = endpoint.ok_or(ApiError::Conflict)?;
    let (name, user) = crate::hosting::database_names(&op.resource_id);
    let current = store
        .journal
        .lock()
        .await
        .databases
        .get(&binding.instance_id)
        .cloned()
        .ok_or(ApiError::Forbidden)?;
    if !current.initialized || current.deleted {
        return Err(ApiError::Forbidden);
    }
    if current
        .users
        .get(&binding.user_id)
        .is_some_and(|v| v != &format!("{user}@%"))
        || current
            .databases
            .get(&binding.database_id)
            .is_some_and(|v| v != &name)
    {
        return Err(ApiError::Forbidden);
    }
    if !current.users.contains_key(&binding.user_id) {
        database_provisioning::execute(
            store,
            &instance_op,
            &binding.instance,
            &endpoint,
            &LogicalOperation::CreateUser {
                id: binding.user_id.clone(),
                username: user,
                host: Some("%".into()),
                acknowledge_wildcard: true,
                password: password.into(),
            },
        )
        .await?;
    }
    if !current.databases.contains_key(&binding.database_id) {
        database_provisioning::execute(
            store,
            &instance_op,
            &binding.instance,
            &endpoint,
            &LogicalOperation::CreateDatabase {
                id: binding.database_id.clone(),
                name,
                owner_id: None,
            },
        )
        .await?;
    }
    database_provisioning::execute(
        store,
        &instance_op,
        &binding.instance,
        &endpoint,
        &LogicalOperation::Permissions {
            database_id: binding.database_id.clone(),
            user_id: binding.user_id.clone(),
            policy: Permissions::preset(Engine::Mariadb, PermissionPreset::ApplicationOwner),
        },
    )
    .await?;
    let mut monitor = Client::connect(
        Engine::Mariadb,
        &endpoint,
        &service_user(&binding.instance_id, true),
        &Password::new(binding.instance.monitor_password.clone())?,
    )
    .await?;
    monitor.health().await?;
    {
        let mut journal = store.journal.lock().await;
        let entry = journal
            .databases
            .get_mut(&binding.instance_id)
            .ok_or(ApiError::Internal)?;
        entry
            .associations
            .insert(op.resource_id.clone(), binding.database_id.clone());
        store.save(&journal).await?;
    }
    own(
        store,
        &component(&binding.instance_id, "database-instance"),
        "container",
    )
    .await
}
pub fn hostname(binding: &ManagedWebsiteDatabase) -> String {
    label_name(&binding.instance_id, "database-instance")
}
