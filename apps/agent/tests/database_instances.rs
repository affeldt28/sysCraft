//! Runs only inside the disposable nested Docker engine from ops/testing/database-instances.sh.
use syscraft_agent::{
    databases::{InstanceSpec, execute},
    operations::{Action, Operation, Store},
};
use syscraft_database::{
    credentials::Password,
    models::{Engine, InstanceConfiguration},
};
#[tokio::test]
#[ignore = "requires the disposable nested-engine runner"]
async fn managed_instances_survive_restart_and_retain_storage() {
    assert_eq!(
        std::env::var("SYSCRAFT_DATABASE_INSTANCE_TEST").unwrap(),
        "disposable-nested-engine"
    );
    assert_eq!(std::env::consts::OS, "linux");
    let docker = bollard::Docker::connect_with_local_defaults().unwrap();
    let info = docker.info().await.unwrap();
    assert!(
        info.labels
            .unwrap_or_default()
            .iter()
            .any(|v| v == "io.syscraft.integration=true")
    );
    let directory = std::path::PathBuf::from(format!(
        "/tmp/syscraft-instance-test-{}",
        uuid::Uuid::new_v4()
    ));
    let store = Store::open(
        "a".repeat(64),
        "disposable-instance-test".into(),
        directory.join("journal.json"),
    )
    .await
    .unwrap();
    for engine in [Engine::Mariadb, Engine::Postgres] {
        let id = uuid::Uuid::new_v4().to_string();
        let mut spec = InstanceSpec {
            command: "deploy".into(),
            mutation: None,
            recovery_of: None,
            configuration: InstanceConfiguration {
                engine,
                version: match engine {
                    Engine::Mariadb => "11.8",
                    Engine::Postgres => "18",
                }
                .into(),
                cpu_cores: 1.,
                memory_mib: 512,
                max_connections: 50,
            },
            admin_password: Password::generate().unwrap().expose().into(),
            monitor_password: Password::generate().unwrap().expose().into(),
            bootstrap_password: Some(Password::generate().unwrap().expose().into()),
            acknowledge_dependencies: false,
        };
        let operation = Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: id.clone(),
            project_id: id.clone(),
            server_identity: store.identity.clone(),
            docker_id: None,
            request: Action::DatabaseOperation {
                spec: Box::new(spec.clone()),
            },
        };
        execute(&store, &operation, &spec).await.unwrap();
        let container = {
            store
                .journal
                .lock()
                .await
                .resources
                .get(&syscraft_agent::hosting::component(
                    &id,
                    "database-instance",
                ))
                .unwrap()
                .clone()
        };
        let actual = docker
            .inspect_container(&container.docker_id, None)
            .await
            .unwrap();
        assert!(
            actual
                .host_config
                .unwrap()
                .port_bindings
                .unwrap_or_default()
                .is_empty()
        );
        let volume = {
            store
                .journal
                .lock()
                .await
                .resources
                .get(&syscraft_agent::hosting::component(&id, "database-storage"))
                .unwrap()
                .docker_id
                .clone()
        };
        spec.bootstrap_password = None;
        spec.acknowledge_dependencies = true;
        for command in ["restart", "inspect", "stop", "start", "stop", "delete"] {
            spec.command = command.into();
            execute(&store, &operation, &spec).await.unwrap();
        }
        assert!(
            docker
                .inspect_container(&container.docker_id, None)
                .await
                .is_err()
        );
        assert!(docker.inspect_volume(&volume).await.is_ok());
        assert!(store.journal.lock().await.databases[&id].deleted);
    }
}

#[tokio::test]
#[ignore = "requires the disposable nested-engine runner"]
async fn two_wordpress_sites_use_managed_mariadb_and_survive_restart() {
    use serde_json::json;
    use std::collections::BTreeMap;
    use syscraft_agent::{
        database_websites::ManagedWebsiteDatabase,
        hosting::{self, WebsiteSpec},
    };
    assert_eq!(
        std::env::var("SYSCRAFT_DATABASE_INSTANCE_TEST").unwrap(),
        "disposable-nested-engine"
    );
    assert_eq!(std::env::consts::OS, "linux");
    let docker = bollard::Docker::connect_with_local_defaults().unwrap();
    assert!(
        docker
            .info()
            .await
            .unwrap()
            .labels
            .unwrap_or_default()
            .iter()
            .any(|v| v == "io.syscraft.integration=true")
    );
    let directory = std::path::PathBuf::from(format!(
        "/tmp/syscraft-instance-test-{}",
        uuid::Uuid::new_v4()
    ));
    let store = Store::open(
        "a".repeat(64),
        "disposable-wordpress-test".into(),
        directory.join("journal.json"),
    )
    .await
    .unwrap();
    let instance_id = uuid::Uuid::new_v4().to_string();
    let server_id = uuid::Uuid::new_v4().to_string();
    let mut instance = InstanceSpec {
        command: "deploy".into(),
        mutation: None,
        recovery_of: None,
        configuration: InstanceConfiguration {
            engine: Engine::Mariadb,
            version: "11.8".into(),
            cpu_cores: 1.,
            memory_mib: 512,
            max_connections: 50,
        },
        admin_password: Password::generate().unwrap().expose().into(),
        monitor_password: Password::generate().unwrap().expose().into(),
        bootstrap_password: Some(Password::generate().unwrap().expose().into()),
        acknowledge_dependencies: false,
    };
    let instance_op = Operation {
        id: uuid::Uuid::new_v4().to_string(),
        resource_id: instance_id.clone(),
        project_id: instance_id.clone(),
        server_identity: store.identity.clone(),
        docker_id: None,
        request: Action::DatabaseOperation {
            spec: Box::new(instance.clone()),
        },
    };
    execute(&store, &instance_op, &instance).await.unwrap();
    instance.command = "inspect".into();
    instance.bootstrap_password = None;
    let mut sites = vec![];
    for title in ["Site A", "Site B"] {
        let site_id = uuid::Uuid::new_v4().to_string();
        let binding = ManagedWebsiteDatabase {
            instance_id: instance_id.clone(),
            database_id: hosting::component(&site_id, "database"),
            user_id: hosting::component(&site_id, "database-user"),
            instance: instance.clone(),
        };
        let spec:WebsiteSpec=serde_json::from_value(json!({"managed_database":binding,"server_id":server_id,"title":title,"hostnames":[format!("site-{}.localhost",site_id)],"runtime":{"type":"wordpress","version_policy":"stable","php":{"version":"8.4","memory_mib":128,"upload_mib":64,"execution_seconds":60,"opcache":true},"cpu_cores":1,"memory_mib":512,"restart_policy":"unless-stopped"},"secrets":{"database_password":Password::generate().unwrap().expose(),"admin_password":"unique-administrator-password","admin_username":"owner","admin_email":"owner@example.test","language":"en_US","salts":(["AUTH_KEY","SECURE_AUTH_KEY","LOGGED_IN_KEY","NONCE_KEY","AUTH_SALT","SECURE_AUTH_SALT","LOGGED_IN_SALT","NONCE_SALT"].into_iter().map(|key|(key,"b".repeat(64))).collect::<BTreeMap<_,_>>())},"database_root_password":"c".repeat(64),"command":"deploy","wordpress_command":null,"slug":null,"purge_data":false,"purge_database":false,"acknowledge_no_backup":false})).unwrap();
        let op = Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: site_id.clone(),
            project_id: site_id.clone(),
            server_identity: store.identity.clone(),
            docker_id: None,
            request: Action::WebsiteOperation {
                spec: Box::new(spec.clone()),
            },
        };
        hosting::execute(&store, &op, &spec).await.unwrap();
        assert_eq!(
            hosting::observe(&store, &site_id).await.unwrap()["status"],
            "running"
        );
        sites.push((op, spec));
    }
    {
        let journal = store.journal.lock().await;
        assert_eq!(journal.databases[&instance_id].databases.len(), 2);
        assert_eq!(journal.databases[&instance_id].users.len(), 2);
    }
    instance.command = "restart".into();
    instance.acknowledge_dependencies = true;
    execute(&store, &instance_op, &instance).await.unwrap();
    for (op, spec) in &sites {
        let mut restarted = spec.clone();
        restarted.command = "restart".into();
        hosting::execute(&store, op, &restarted).await.unwrap();
    }

    // Rotate one site's account and runtime together, then verify real HTTP readiness.
    let (rotation_site, original_site) = &sites[0];
    let mut rotated_site = original_site.clone();
    rotated_site.command = "configure".into();
    rotated_site.acknowledge_no_backup = true;
    rotated_site.secrets.database_password = Password::generate().unwrap().expose().into();
    let binding = rotated_site.managed_database.clone().unwrap();
    let mut rotation = instance.clone();
    rotation.command = "provision".into();
    rotation.acknowledge_dependencies = false;
    let user = format!("fw_{}", &rotation_site.resource_id.replace('-', "")[..24]);
    rotation.mutation=Some(serde_json::from_value(json!({"kind":"rotate_password","id":binding.user_id,"username":user,"host":"%","acknowledge_wildcard":true,"password":rotated_site.secrets.database_password,"website":rotated_site})).unwrap());
    execute(&store, &instance_op, &rotation).await.unwrap();
    assert_eq!(
        hosting::observe(&store, &rotation_site.resource_id)
            .await
            .unwrap()["status"],
        "running"
    );
    let (op, mut deleted) = sites.remove(0);
    deleted.command = "delete".into();
    hosting::execute(&store, &op, &deleted).await.unwrap();
    let (remaining, _) = &sites[0];
    assert_eq!(
        hosting::observe(&store, &remaining.resource_id)
            .await
            .unwrap()["status"],
        "running"
    );
    assert_eq!(
        store.journal.lock().await.databases[&instance_id]
            .databases
            .len(),
        2
    );
    instance.command = "stop".into();
    execute(&store, &instance_op, &instance).await.unwrap();
    instance.command = "delete".into();
    assert!(execute(&store, &instance_op, &instance).await.is_err());
}
