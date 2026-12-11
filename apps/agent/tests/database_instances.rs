//! Runs only inside the disposable nested Docker engine from ops/testing/database-instances.sh.
use syscraft_agent::{
    databases::{InstanceSpec, execute},
    operations::{Action, Operation, Store},
};
use syscraft_database::{
    credentials::Password,
    models::{Engine, InstanceConfiguration, PostgresCutoverState},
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
        if std::env::var_os("SYSCRAFT_RESTIC_BIN").is_some() {
            Box::pin(verify_logical_restore(
                &store,
                &docker,
                &operation,
                &spec,
                &container.docker_id,
            ))
            .await;
        }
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
        Box::pin(hosting::execute(&store, &op, &spec))
            .await
            .unwrap();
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
        Box::pin(hosting::execute(&store, op, &restarted))
            .await
            .unwrap();
    }

    let (refresh_site, refresh_runtime) = &sites[1];
    let before_refresh = hosting::observe(&store, &refresh_site.resource_id)
        .await
        .unwrap();
    let mut refresh = refresh_runtime.clone();
    refresh.command = "configure".into();
    refresh.acknowledge_no_backup = true;
    refresh.refresh_image = true;
    Box::pin(hosting::execute(&store, refresh_site, &refresh))
        .await
        .unwrap();
    let after_refresh = hosting::observe(&store, &refresh_site.resource_id)
        .await
        .unwrap();
    assert_eq!(
        after_refresh["container_id"],
        before_refresh["container_id"]
    );
    assert_eq!(after_refresh["status"], "running");
    assert!(
        after_refresh["steps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|step| step == "container_image_current")
    );

    let mut php_update = refresh_runtime.clone();
    php_update.command = "configure".into();
    php_update.acknowledge_no_backup = true;
    php_update.runtime.php.version = "8.3".into();
    Box::pin(hosting::execute(&store, refresh_site, &php_update))
        .await
        .unwrap();
    let after_update = hosting::observe(&store, &refresh_site.resource_id)
        .await
        .unwrap();
    assert_ne!(after_update["container_id"], before_refresh["container_id"]);
    assert_eq!(after_update["volume_id"], before_refresh["volume_id"]);
    assert_eq!(after_update["runtime"]["php"]["version"], "8.3");
    assert_eq!(after_update["status"], "running");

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
    if std::env::var_os("SYSCRAFT_RESTIC_BIN").is_some() {
        Box::pin(verify_wordpress_snapshot(
            &store,
            rotation_site,
            &rotated_site,
        ))
        .await;
    }
    let (op, mut deleted) = sites.remove(0);
    deleted.command = "delete".into();
    Box::pin(hosting::execute(&store, &op, &deleted))
        .await
        .unwrap();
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
        if std::env::var_os("SYSCRAFT_RESTIC_BIN").is_some() {
            3
        } else {
            2
        }
    );
    instance.command = "stop".into();
    execute(&store, &instance_op, &instance).await.unwrap();
    instance.command = "delete".into();
    assert!(execute(&store, &instance_op, &instance).await.is_err());
}

async fn verify_wordpress_snapshot(
    store: &Store,
    site: &Operation,
    spec: &syscraft_agent::hosting::WebsiteSpec,
) {
    use serde_json::json;
    let repo = uuid::Uuid::new_v4().to_string();
    let policy = uuid::Uuid::new_v4().to_string();
    let config = json!({"id":repo,"destination":{"type":"local"},"password":"b".repeat(64),
        "access_key":null,"secret_key":null});
    let binding = spec.managed_database.as_ref().unwrap();
    backup_request(store, &repo, &config, json!({"command":"initialize"})).await;
    let (captured, capture_body) = backup_request(
        store,
        &repo,
        &config,
        json!({
            "command":"backup",
            "source":{"type":"website","website_id":site.resource_id,"database":{
                "instance_id":binding.instance_id,"database_id":binding.database_id,
                "admin_password":binding.instance.admin_password
            }},
            "policy_id":policy,"run_id":uuid::Uuid::new_v4(),"consistency":"offline"
        }),
    )
    .await;
    let docker = bollard::Docker::connect_with_local_defaults().unwrap();
    let application = store.journal.lock().await.resources
        [&syscraft_agent::hosting::component(&site.resource_id, "wordpress")]
        .clone();
    let marker = "<?php $upgrading = 123;";
    let content = format!("{marker} /* backup {} */", captured.id);
    syscraft_agent::backup::docker_stream::command_to_file(
        &docker,
        &application.docker_id,
        vec![
            "sh".into(),
            "-ec".into(),
            "printf '%s' \"$1\" > /var/www/html/.maintenance".into(),
            "syscraft".into(),
            content,
        ],
        vec![],
        None,
        None,
        1024,
    )
    .await
    .unwrap();
    docker
        .stop_container(
            &application.docker_id,
            Some(bollard::query_parameters::StopContainerOptions {
                t: Some(0),
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    {
        let mut journal = store.journal.lock().await;
        let operation = journal.operations.get_mut(&captured.id).unwrap();
        operation.status = "Interrupted".into();
        operation.manual_intervention = true;
        let recovery = journal
            .backup_recovery
            .entry(captured.id.clone())
            .or_default();
        recovery.stopped.push(application.clone());
        recovery.wordpress_maintenance =
            Some(syscraft_agent::backup::models::WordpressMaintenance {
                application: application.clone(),
                timestamp: 123,
            });
        store.save(&journal).await.unwrap();
    }
    tokio::time::timeout(std::time::Duration::from_secs(120), async {
        loop {
            let restored = Box::pin(syscraft_agent::mutations::submit(
                store.clone(),
                &capture_body,
            ))
            .await
            .unwrap();
            if restored.status != "Running" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    })
    .await
    .unwrap();
    syscraft_agent::backup::docker_stream::command_to_file(
        &docker,
        &application.docker_id,
        vec![
            "test".into(),
            "!".into(),
            "-e".into(),
            "/var/www/html/.maintenance".into(),
        ],
        vec![],
        None,
        None,
        1024,
    )
    .await
    .unwrap();
    eprintln!("Verified WordPress maintenance marker cleanup after interrupted capture");
    {
        let mut journal = store.journal.lock().await;
        // The snapshot already existed before the synthetic interruption.
        // Restore the fixture's original receipt after exercising cleanup.
        assert!(
            journal.backup_recovery[&captured.id]
                .wordpress_maintenance
                .is_none()
        );
        journal
            .operations
            .insert(captured.id.clone(), captured.clone());
        journal.backup_recovery.remove(&captured.id);
        store.save(&journal).await.unwrap();
    }
    let captured = captured.result.unwrap();
    assert_eq!(
        captured["manifest"]["wordpress_runtime"],
        json!(spec.runtime)
    );
    let (verified, _) = backup_request(
        store,
        &repo,
        &config,
        json!({
            "command":"verify_files","snapshot_id":captured["snapshot"]["id"],
            "resource_id":site.resource_id,"policy_id":policy,"resource_type":"website"
        }),
    )
    .await;
    assert_eq!(verified.result.unwrap()["verification"], "files_verified");
    eprintln!("Verified the WordPress archive with live Restic");
    let target_id = uuid::Uuid::new_v4().to_string();
    let mut target = serde_json::to_value(spec).unwrap();
    target["command"] = json!("deploy");
    target["hostnames"] = json!([format!("restore-{target_id}.localhost")]);
    target["secrets"]["database_password"] = json!(Password::generate().unwrap().expose());
    target["managed_database"]["database_id"] =
        json!(syscraft_agent::hosting::component(&target_id, "database"));
    target["managed_database"]["user_id"] = json!(syscraft_agent::hosting::component(
        &target_id,
        "database-user"
    ));
    target["restore"] = json!({
        "repository": config,
        "limits": {"timeout_seconds":120,"temporary_bytes":536870912,"download_kib":0,"upload_kib":0},
        "snapshot_id": captured["snapshot"]["id"],"resource_id":site.resource_id,"policy_id":policy,
    });
    let target: syscraft_agent::hosting::WebsiteSpec = serde_json::from_value(target).unwrap();
    let op = Operation {
        id: uuid::Uuid::new_v4().to_string(),
        resource_id: target_id.clone(),
        project_id: target_id.clone(),
        server_identity: store.identity.clone(),
        docker_id: None,
        request: Action::WebsiteOperation {
            spec: Box::new(target.clone()),
        },
    };
    let mut interrupted = op.clone();
    let staged_id = uuid::Uuid::new_v4().to_string();
    interrupted.id = uuid::Uuid::new_v4().to_string();
    interrupted.resource_id = staged_id.clone();
    interrupted.project_id = staged_id.clone();
    let Action::WebsiteOperation { spec: staging } = &mut interrupted.request else {
        unreachable!();
    };
    staging.hostnames = vec![format!("restore-{staged_id}.localhost")];
    let staging_database = staging.managed_database.as_mut().unwrap();
    staging_database.database_id = syscraft_agent::hosting::component(&staged_id, "database");
    staging_database.user_id = syscraft_agent::hosting::component(&staged_id, "database-user");
    let (recovered, checkpoint) =
        Box::pin(interrupt_restore(store, &interrupted, "wordpress_runtime")).await;
    assert_eq!(recovered.status, "Interrupted");
    assert!(recovered.manual_intervention);
    assert!(checkpoint.websites.contains_key(&staged_id));
    assert!(
        syscraft_agent::hosting::observe(store, &site.resource_id)
            .await
            .unwrap()["status"]
            == "running"
    );

    eprintln!("Verified WordPress staging recovery after terminating the restore process");
    Box::pin(syscraft_agent::hosting::execute(store, &op, &target))
        .await
        .unwrap();
    assert_eq!(
        syscraft_agent::hosting::observe(store, &target_id)
            .await
            .unwrap()["status"],
        "running"
    );
    assert_eq!(
        syscraft_agent::hosting::observe(store, &site.resource_id)
            .await
            .unwrap()["status"],
        "running"
    );
}

async fn backup_request(
    store: &Store,
    repo: &str,
    config: &serde_json::Value,
    request: serde_json::Value,
) -> (syscraft_agent::operations::Receipt, Vec<u8>) {
    use serde_json::json;
    use syscraft_agent::mutations::submit;

    let body = serde_json::to_vec(&json!({
        "id":uuid::Uuid::new_v4(),"resource_id":repo,"project_id":repo,
        "server_identity":store.identity,"docker_id":null,"request":{
            "action":"backup_operation","spec":{
                "repository":config,"limits":{"timeout_seconds":120,"temporary_bytes":536870912,
                "download_kib":0,"upload_kib":0},"request":request
            }
        }
    }))
    .unwrap();
    for _ in 0..1200 {
        let receipt = Box::pin(submit(store.clone(), &body)).await.unwrap();
        if receipt.status != "Running" {
            assert_eq!(
                receipt.status, "Succeeded",
                "{}: {receipt:?}",
                request["command"]
            );
            return (receipt, body);
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    panic!("backup operation did not finish");
}

async fn verify_logical_restore(
    store: &Store,
    docker: &bollard::Docker,
    operation: &Operation,
    instance: &InstanceSpec,
    container: &str,
) {
    use serde_json::json;
    use syscraft_agent::{backup::docker_stream::command_to_file, mutations::submit};
    use syscraft_database::{
        client::{Client, Target},
        validation::Identifier,
    };
    let engine = instance.configuration.engine;
    let maria = engine == Engine::Mariadb;
    let mut spec = instance.clone();
    spec.command = "provision".into();
    let source = uuid::Uuid::new_v4().to_string();
    let owner = uuid::Uuid::new_v4().to_string();
    let password = Password::generate().unwrap();
    let username = "backup_fixture_writer";
    let name = "backup_fixture_source";
    let role_host = maria.then_some("%");
    let policy = if maria {
        Some(
            json!({"engine":"mariadb","privileges":["SELECT","CREATE","INSERT","SHOW_VIEW","TRIGGER","CREATE_ROUTINE","EVENT"]}),
        )
    } else {
        None
    };
    for mutation in [
        Some(json!({"kind":"create_user","id":owner,"username":username,"host":role_host,
            "acknowledge_wildcard":maria,"password":password.expose()})),
        Some(json!({"kind":"create_database","id":source,"name":name,
            "owner_id":(!maria).then_some(&owner)})),
        policy.map(|policy| json!({"kind":"permissions","database_id":source,"user_id":owner,"policy":policy})),
    ].into_iter().flatten() {
        spec.mutation = Some(serde_json::from_value(mutation).unwrap());
        execute(store, operation, &spec).await.unwrap();
    }
    let instance_id = &operation.resource_id;
    let hostname = format!(
        "syscraft-{}-database-instance",
        instance_id.replace('-', "")
    );
    let sql = if maria {
        "CREATE TABLE proof (id integer primary key); INSERT INTO proof VALUES (42),(73); CREATE PROCEDURE count_proof() SELECT count(*) FROM proof; CREATE EVENT later_proof ON SCHEDULE AT CURRENT_TIMESTAMP + INTERVAL 2 HOUR ON COMPLETION PRESERVE ENABLE DO INSERT INTO proof VALUES (99);"
    } else {
        "CREATE TABLE proof (id integer primary key); INSERT INTO proof VALUES (42),(73);"
    };
    let (argv, env) = if maria {
        (
            vec![
                "mariadb".into(),
                format!("--host={hostname}"),
                format!("--user={username}"),
                format!("--database={name}"),
                "--execute".into(),
                sql.into(),
            ],
            vec![format!("MYSQL_PWD={}", password.expose())],
        )
    } else {
        (
            vec![
                "psql".into(),
                format!("--host={hostname}"),
                format!("--username={username}"),
                format!("--dbname={name}"),
                "--command".into(),
                sql.into(),
            ],
            vec![format!("PGPASSWORD={}", password.expose())],
        )
    };
    command_to_file(docker, container, argv, env, None, None, 65536)
        .await
        .unwrap();
    let repo = uuid::Uuid::new_v4().to_string();
    let config = json!({"id":repo,"destination":{"type":"local"},"password":"b".repeat(64),
        "access_key":null,"secret_key":null});
    backup_request(store, &repo, &config, json!({"command":"initialize"})).await;
    let policy = uuid::Uuid::new_v4().to_string();
    let (captured, _) = backup_request(store, &repo, &config, json!({
        "command":"backup","source":{"type":"database","database":{
            "instance_id":instance_id,"database_id":source,"admin_password":instance.admin_password,
        }},"policy_id":policy,"run_id":uuid::Uuid::new_v4(),"consistency":"best_effort"
    })).await;
    spec.command = "inspect".into();
    spec.mutation = None;
    let target_id = uuid::Uuid::new_v4().to_string();
    let account_id = syscraft_agent::hosting::component(&target_id, "restore-account");
    let target_password = Password::generate().unwrap();
    let captured = captured.result.unwrap();
    let (receipt, restore_body) = backup_request(
        store,
        &repo,
        &config,
        json!({
            "command":"restore_database","snapshot_id":captured["snapshot"]["id"],
            "resource_id":source,"policy_id":policy,"target":{
                "instance_id":instance_id,"database_id":target_id,"account_id":account_id,
                "name":"backup_fixture_restored","password":target_password.expose(),"instance":spec
            }
        }),
    )
    .await;
    let restored = receipt.result.unwrap();
    assert_eq!(restored["restored_resource_id"], target_id);
    assert_eq!(restored["verified_tables"], 1);
    if maria {
        let output =
            std::env::temp_dir().join(format!("syscraft-routine-{}", uuid::Uuid::new_v4()));
        command_to_file(
            docker,
            container,
            vec![
                "mariadb".into(),
                format!("--host={hostname}"),
                format!("--user=restore_{}", account_id.replace('-', "")),
                "--database=backup_fixture_restored".into(),
                "--batch".into(),
                "--skip-column-names".into(),
                "--execute=CALL count_proof(); SELECT STATUS, DEFINER FROM information_schema.EVENTS WHERE EVENT_SCHEMA=DATABASE() AND EVENT_NAME='later_proof'".into(),
            ],
            vec![format!("MYSQL_PWD={}", target_password.expose())],
            Some(&output),
            None,
            65536,
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&output).unwrap().trim(),
            format!("2\nDISABLED\trestore_{}@%", account_id.replace('-', ""))
        );
        std::fs::remove_file(output).unwrap();
    }
    let inspection = docker.inspect_container(container, None).await.unwrap();
    let networks = inspection.network_settings.unwrap().networks.unwrap();
    let address = networks
        .values()
        .next()
        .unwrap()
        .ip_address
        .as_ref()
        .unwrap()
        .parse()
        .unwrap();
    let endpoint = Target::private_docker(address, engine.port()).unwrap();
    for (name, user, key) in [
        ("backup_fixture_source", username.to_owned(), &password),
        (
            "backup_fixture_restored",
            format!("restore_{}", account_id.replace('-', "")),
            &target_password,
        ),
    ] {
        let signature = Client::verify_restored_database(
            engine,
            &endpoint,
            &Identifier::new(engine, &user).unwrap(),
            key,
            &Identifier::new(engine, name).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(signature, vec![("proof".into(), 2)]);
    }
    eprintln!("Verified {engine:?} logical restore and source/target credentials");
    if engine == Engine::Postgres {
        Box::pin(async {
            let service = syscraft_agent::databases::service_user(instance_id, false);
            let secret = Password::new(instance.admin_password.clone()).unwrap();
            let mut provisioner = Client::connect(engine, &endpoint, &service, &secret)
                .await
                .unwrap();
            let live = Identifier::new(engine, name).unwrap();
            let staged = Identifier::new(engine, "backup_fixture_restored").unwrap();
            let rollback = Identifier::new(engine, "backup_fixture_rollback").unwrap();
            let live_oid = provisioner
                .postgres_database_oid(&live)
                .await
                .unwrap()
                .unwrap();
            let staged_oid = provisioner
                .postgres_database_oid(&staged)
                .await
                .unwrap()
                .unwrap();
            // A live session on the staged database blocks the second rename and
            // PostgreSQL must roll back the first rename with it.
            let attached = Client::connect_database(engine, &endpoint, &service, &secret, &staged)
                .await
                .unwrap();
            assert!(
                provisioner
                    .exchange_postgres_databases(
                        (&live, live_oid),
                        (&staged, staged_oid),
                        &rollback
                    )
                    .await
                    .is_err()
            );
            assert_eq!(
                provisioner.postgres_database_oid(&live).await.unwrap(),
                Some(live_oid)
            );
            assert_eq!(
                provisioner.postgres_database_oid(&rollback).await.unwrap(),
                None
            );
            assert_eq!(
                Box::pin(provisioner.postgres_cutover_state(
                    (&live, live_oid),
                    (&staged, staged_oid),
                    &rollback,
                ))
                .await
                .unwrap(),
                PostgresCutoverState::Prepared
            );
            drop(attached);
            let staged_owner =
                Identifier::new(engine, &format!("restore_{}", account_id.replace('-', "")))
                    .unwrap();
            let live_owner = Identifier::new(engine, username).unwrap();
            let mut staging = Box::pin(Client::connect_database(
                engine, &endpoint, &service, &secret, &staged,
            ))
            .await
            .unwrap();
            assert!(
                Box::pin(staging.prepare_postgres_cutover_owner(
                    live_oid,
                    &staged_owner,
                    &live_owner,
                ))
                .await
                .is_err()
            );
            drop(staging);
            provisioner
                .exchange_postgres_databases((&live, live_oid), (&staged, staged_oid), &rollback)
                .await
                .unwrap();
            assert_eq!(
                provisioner.postgres_database_oid(&live).await.unwrap(),
                Some(staged_oid)
            );
            assert_eq!(
                provisioner.postgres_database_oid(&rollback).await.unwrap(),
                Some(live_oid)
            );
            for (recorded_oid, expected) in [
                (live_oid, PostgresCutoverState::Committed),
                (i64::MAX, PostgresCutoverState::Diverged),
            ] {
                assert_eq!(
                    Box::pin(provisioner.postgres_cutover_state(
                        (&live, recorded_oid),
                        (&staged, staged_oid),
                        &rollback,
                    ))
                    .await
                    .unwrap(),
                    expected
                );
            }
            provisioner
                .exchange_postgres_databases((&live, staged_oid), (&rollback, live_oid), &staged)
                .await
                .unwrap();
            eprintln!("Verified atomic PostgreSQL database cutover and rollback");
        })
        .await;
    }
    {
        let mut journal = store.journal.lock().await;
        let interrupted = journal.operations.get_mut(&receipt.id).unwrap();
        interrupted.status = "Interrupted".into();
        interrupted.manual_intervention = true;
        interrupted.result = Some(json!({"steps":["importing_logical_backup"]}));
        store.save(&journal).await.unwrap();
    }
    let recovered = tokio::time::timeout(std::time::Duration::from_secs(120), async {
        loop {
            let state = Box::pin(submit(store.clone(), &restore_body))
                .await
                .unwrap();
            if state.status != "Running" {
                return state;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        recovered.code.as_deref(),
        Some("backup_interrupted_cleaned")
    );
    assert!(!recovered.manual_intervention);
    let mut import: Operation = serde_json::from_slice(&restore_body).unwrap();
    import.id = uuid::Uuid::new_v4().to_string();
    let (crashed_import, _) = Box::pin(interrupt_restore(
        store,
        &import,
        "importing_logical_backup",
    ))
    .await;
    assert_eq!(crashed_import.status, "Failed", "{crashed_import:?}");
    assert_eq!(
        crashed_import.code.as_deref(),
        Some("backup_interrupted_cleaned")
    );
    assert!(!crashed_import.manual_intervention);
    eprintln!("Verified {engine:?} restore recovery after terminating the import process");
    let mut admin = Client::connect(
        engine,
        &endpoint,
        &syscraft_agent::databases::service_user(instance_id, false),
        &Password::new(instance.admin_password.clone()).unwrap(),
    )
    .await
    .unwrap();
    assert!(
        !admin
            .database_exists(&Identifier::new(engine, "backup_fixture_restored").unwrap())
            .await
            .unwrap()
    );
    assert!(
        !admin
            .user_exists(
                &Identifier::new(engine, &format!("restore_{}", account_id.replace('-', "")))
                    .unwrap(),
                role_host
            )
            .await
            .unwrap()
    );
    let original = Client::verify_restored_database(
        engine,
        &endpoint,
        &Identifier::new(engine, username).unwrap(),
        &password,
        &Identifier::new(engine, name).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(original, vec![("proof".into(), 2)]);
    if engine == Engine::Mariadb {
        Box::pin(async {
            let live = Identifier::new(engine, "backup_fixture_live").unwrap();
            let staged = Identifier::new(engine, "backup_fixture_stage").unwrap();
            let rollback = Identifier::new(engine, "backup_fixture_rollback").unwrap();
            let mut monitor = Client::connect(
                engine,
                &endpoint,
                &syscraft_agent::databases::service_user(instance_id, true),
                &Password::new(instance.monitor_password.clone()).unwrap(),
            )
            .await
            .unwrap();
            for database in [&live, &staged, &rollback] {
                admin.create_database(database, None).await.unwrap();
            }
            assert!(
                admin
                    .exchange_maria_tables(
                        &mut monitor,
                        &Identifier::new(engine, name).unwrap(),
                        &staged,
                        &rollback
                    )
                    .await
                    .is_err()
            );
            let service = syscraft_agent::databases::service_user(instance_id, false);
            let command = |sql: String| {
                vec![
                    "mariadb".into(),
                    format!("--host={hostname}"),
                    format!("--user={service}"),
                    "--batch".into(),
                    "--skip-column-names".into(),
                    "--execute".into(),
                    sql,
                ]
            };
            let test_environment = || vec![format!("MYSQL_PWD={}", instance.admin_password)];
            let tables = [(&live, 1), (&staged, 2)].into_iter().map(|(database, row)| {
                let schema = database.quoted(engine);
                format!(
                    "CREATE TABLE {schema}.proof (id INT PRIMARY KEY);
                     CREATE TABLE {schema}.child (id INT REFERENCES {schema}.proof(id));
                     INSERT INTO {schema}.proof VALUES ({row}); INSERT INTO {schema}.child VALUES ({row});"
                )
            }).collect::<Vec<_>>().join(" ");
            command_to_file(
                docker,
                container,
                command(tables),
                test_environment(),
                None,
                None,
                65536,
            )
            .await
            .unwrap();
            let other = Identifier::new(engine, name).unwrap().quoted(engine);
            let cross_schema = format!("CREATE TABLE {other}.external_child (id INT REFERENCES {}.proof(id))", live.quoted(engine));
            command_to_file(docker, container, command(cross_schema), test_environment(), None, None, 65536).await.unwrap();
            assert!(admin.exchange_maria_tables(&mut monitor, &live, &staged, &rollback).await.is_err());
            command_to_file(docker, container, command(format!("DROP TABLE {other}.external_child")), test_environment(), None, None, 65536).await.unwrap();
            let attached = Client::connect_database(
                engine,
                &endpoint,
                &service,
                &Password::new(instance.admin_password.clone()).unwrap(),
                &staged,
            )
            .await
            .unwrap();
            assert!(
                admin
                    .exchange_maria_tables(&mut monitor, &live, &staged, &rollback)
                    .await
                    .is_err()
            );
            drop(attached);
            tokio::time::timeout(std::time::Duration::from_secs(5), async {
                while monitor
                    .database_information(&staged)
                    .await
                    .unwrap()
                    .connections
                    != 0
                {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            })
            .await
            .unwrap();
            admin
                .exchange_maria_tables(&mut monitor, &live, &staged, &rollback)
                .await
                .unwrap();
            let result_path =
                std::env::temp_dir().join(format!("syscraft-maria-{}", uuid::Uuid::new_v4()));
            let select = format!(
                "SELECT id FROM {}.proof; SELECT id FROM {}.proof;
                 SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE
                 WHERE TABLE_SCHEMA IN ('{}','{}') AND TABLE_NAME = 'child'
                   AND REFERENCED_TABLE_SCHEMA = TABLE_SCHEMA AND REFERENCED_TABLE_NAME = 'proof';",
                live.quoted(engine),
                rollback.quoted(engine),
                live.as_str(),
                rollback.as_str(),
            );
            command_to_file(
                docker,
                container,
                command(select),
                test_environment(),
                Some(&result_path),
                None,
                65536,
            )
            .await
            .unwrap();
            assert_eq!(std::fs::read_to_string(&result_path).unwrap(), "2\n1\n2\n");
            std::fs::remove_file(result_path).unwrap();
            for database in [&live, &staged, &rollback] {
                admin.delete_database(database).await.unwrap();
            }
            // This fixture already tested routine and event restoration above.
            // Capture a second snapshot with the table-only cutover topology.
            let source_name = Identifier::new(engine, name).unwrap().quoted(engine);
            command_to_file(
                docker,
                container,
                command(format!(
                    "DROP PROCEDURE {source_name}.count_proof; DROP EVENT {source_name}.later_proof;"
                )),
                test_environment(), None, None, 65536,
            ).await.unwrap();
            let (table_snapshot, _) = backup_request(store, &repo, &config, json!({
                "command":"backup","source":{"type":"database","database":{
                    "instance_id":instance_id,"database_id":source,"admin_password":instance.admin_password,
                }},"policy_id":policy,"run_id":uuid::Uuid::new_v4(),"consistency":"best_effort"
            })).await;
            command_to_file(
                docker, container,
                command(format!("INSERT INTO {source_name}.proof VALUES (99)")),
                test_environment(), None, None, 65536,
            ).await.unwrap();
            let stage_id = uuid::Uuid::new_v4().to_string();
            let stage_account = syscraft_agent::hosting::component(&stage_id, "restore-account");
            let stage_password = Password::generate().unwrap();
            let (overwrite, overwrite_body) = backup_request(store, &repo, &config, json!({
                "command":"restore_database","snapshot_id":table_snapshot.result.unwrap()["snapshot"]["id"],
                "resource_id":source,"policy_id":policy,"target":{
                    "instance_id":instance_id,"database_id":stage_id,"account_id":stage_account,
                    "name":"backup_fixture_overwrite","password":stage_password.expose(),"instance":spec,
                    "overwrite":{"database_id":source,"owner_id":owner,"name":name,"password":password.expose()}
                }
            })).await;
            let result = overwrite.result.unwrap();
            assert_eq!(result["restored_resource_id"], source);
            assert_eq!(result["rollback_resource_id"], stage_id);
            let rollback = result["rollback_database"].as_str().unwrap();
            let live_user = Identifier::new(engine, username).unwrap();
            let mut monitor = Client::connect(
                engine,
                &endpoint,
                &syscraft_agent::databases::service_user(instance_id, true),
                &Password::new(instance.monitor_password.clone()).unwrap(),
            ).await.unwrap();
            let original_tables = monitor.maria_table_identities(&Identifier::new(engine, rollback).unwrap()).await.unwrap();
            let staged_tables = monitor.maria_table_identities(&Identifier::new(engine, name).unwrap()).await.unwrap();
            {
                let mut journal = store.journal.lock().await;
                let interrupted = journal.operations.get_mut(&overwrite.id).unwrap();
                interrupted.status = "Interrupted".into();
                interrupted.manual_intervention = true;
                interrupted.result = Some(json!({"steps":["exchanging_mariadb_tables"]}));
                journal.backup_recovery.entry(overwrite.id.clone()).or_default().maria_exchange =
                    Some(syscraft_agent::backup::models::MariaExchange {
                        rollback: rollback.into(), original_tables, staged_tables, verified_tables: 1,
                    });
                store.save(&journal).await.unwrap();
            }
            let reconciled = tokio::time::timeout(std::time::Duration::from_secs(120), async {
                loop {
                    let state = Box::pin(submit(store.clone(), &overwrite_body)).await.unwrap();
                    if state.status != "Running" {
                        break state;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
            }).await.unwrap();
            assert_eq!(reconciled.status, "Succeeded", "{reconciled:?}");
            assert_eq!(reconciled.result.unwrap(), result);
            for (database, rows) in [(name, 2), (rollback, 3)] {
                let signature = Client::verify_restored_database(
                    engine, &endpoint, &live_user, &password,
                    &Identifier::new(engine, database).unwrap(),
                ).await.unwrap();
                assert_eq!(signature, vec![("proof".into(), rows)]);
            }
            let mut cleanup = spec.clone();
            cleanup.command = "provision".into();
            for mutation in [
                json!({"kind":"delete_database","id":stage_id,"name":rollback,"acknowledge_no_backup":true}),
                json!({"kind":"delete_user","id":stage_account,"username":format!("restore_{}", stage_account.replace('-', "")),"host":"%","acknowledge_wildcard":true}),
            ] {
                cleanup.mutation = Some(serde_json::from_value(mutation).unwrap());
                execute(store, operation, &cleanup).await.unwrap();
            }
            eprintln!("Verified MariaDB agent overwrite with retained original data");
        })
        .await;
    }
    if engine == Engine::Postgres {
        Box::pin(async {
            command_to_file(
                docker,
                container,
                vec![
                    "psql".into(),
                    format!("--host={hostname}"),
                    format!("--username={username}"),
                    format!("--dbname={name}"),
                    "--set=ON_ERROR_STOP=1".into(),
                    "--command=INSERT INTO proof VALUES (99)".into(),
                ],
                vec![format!("PGPASSWORD={}", password.expose())],
                None,
                None,
                65536,
            )
            .await
            .unwrap();
            let stage_id = uuid::Uuid::new_v4().to_string();
            let stage_account = syscraft_agent::hosting::component(&stage_id, "restore-account");
            let stage_password = Password::generate().unwrap();
            let (overwritten, overwrite_body) = backup_request(
                store,
                &repo,
                &config,
                json!({
                    "command":"restore_database","snapshot_id":captured["snapshot"]["id"],
                    "resource_id":source,"policy_id":policy,"target":{
                        "instance_id":instance_id,"database_id":stage_id,"account_id":stage_account,
                        "name":"backup_fixture_overwrite","password":stage_password.expose(),"instance":spec,
                        "overwrite":{"database_id":source,"owner_id":owner,"name":name,"password":password.expose()}
                    }
                }),
            )
            .await;
            let result = overwritten.result.unwrap();
            assert_eq!(result["restored_resource_id"], source);
            assert_eq!(result["rollback_resource_id"], stage_id);
            let rollback = result["rollback_database"].as_str().unwrap();
            let live_user = Identifier::new(engine, username).unwrap();
            let live_name = Identifier::new(engine, name).unwrap();
            let rollback_name = Identifier::new(engine, rollback).unwrap();
            let original_oid = admin.postgres_database_oid(&rollback_name).await.unwrap().unwrap();
            let staged_oid = admin.postgres_database_oid(&live_name).await.unwrap().unwrap();
            {
                let mut journal = store.journal.lock().await;
                let record = &journal.databases[instance_id];
                assert_eq!(
                    json!(record.grants[&format!("{stage_id}:{owner}")]),
                    json!(record.grants[&format!("{source}:{owner}")]),
                );
                let interrupted = journal.operations.get_mut(&overwritten.id).unwrap();
                interrupted.status = "Interrupted".into();
                interrupted.manual_intervention = true;
                interrupted.result = Some(json!({"steps":["exchanging_postgres_databases"]}));
                journal.backup_recovery.entry(overwritten.id.clone()).or_default().postgres_exchange =
                    Some(syscraft_agent::backup::models::PostgresExchange {
                        original_oid,
                        staged_oid,
                        verified_tables: 1,
                    });
                store.save(&journal).await.unwrap();
            }
            let recovered = tokio::time::timeout(std::time::Duration::from_secs(120), async {
                loop {
                    let state = Box::pin(submit(store.clone(), &overwrite_body)).await.unwrap();
                    if state.status != "Running" {
                        break state;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
            }).await.unwrap();
            assert_eq!(recovered.status, "Succeeded", "{recovered:?}");
            assert_eq!(recovered.result.unwrap(), result);
            for (database, rows) in [(name, 2), (rollback, 3)] {
                let signature = Client::verify_restored_database(
                    engine, &endpoint, &live_user, &password,
                    &Identifier::new(engine, database).unwrap(),
                ).await.unwrap();
                assert_eq!(signature, vec![("proof".into(), rows)]);
            }
            let mut cleanup = spec.clone();
            cleanup.command = "provision".into();
            for mutation in [
                json!({"kind":"delete_database","id":stage_id,"name":rollback,"acknowledge_no_backup":true}),
                json!({"kind":"delete_user","id":stage_account,"username":format!("restore_{}", stage_account.replace('-', "")),"host":null,"acknowledge_wildcard":false}),
            ] {
                let kind = mutation["kind"].as_str().unwrap().to_owned();
                cleanup.mutation = Some(serde_json::from_value(mutation).unwrap());
                execute(store, operation, &cleanup)
                    .await
                    .unwrap_or_else(|error| panic!("overwrite fixture cleanup {kind}: {error}"));
            }
            eprintln!("Verified PostgreSQL agent overwrite with retained original data");
        })
        .await;
    }
    spec.command = "provision".into();
    for mutation in [
        json!({"kind":"delete_database","id":source,"name":name,"acknowledge_no_backup":true}),
        json!({"kind":"delete_user","id":owner,"username":username,"host":role_host,"acknowledge_wildcard":maria}),
    ] {
        spec.mutation = Some(serde_json::from_value(mutation).unwrap());
        execute(store, operation, &spec).await.unwrap();
    }
}

async fn interrupt_restore(
    source: &Store,
    operation: &Operation,
    step: &str,
) -> (
    syscraft_agent::operations::Receipt,
    syscraft_agent::operations::Journal,
) {
    use std::process::Stdio;
    use syscraft_agent::mutations::submit;
    use syscraft_agent::operations::Journal;
    use tokio::{
        io::AsyncWriteExt,
        process::Command,
        time::{Duration, sleep, timeout},
    };

    let directory = source
        .path
        .as_ref()
        .unwrap()
        .parent()
        .unwrap()
        .join(format!("interrupt-{}", operation.id));
    let path = directory.join("journal.json");
    let store = Store::open(
        source.token.to_string(),
        source.identity.clone(),
        path.clone(),
    )
    .await
    .unwrap();
    store.save(&*source.journal.lock().await).await.unwrap();
    drop(store);

    let body = serde_json::to_vec(operation).unwrap();
    let mut worker = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "restore_crash_worker",
            "--ignored",
            "--nocapture",
        ])
        .env("SYSCRAFT_TEST_RESTORE_JOURNAL", &path)
        .stdin(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut input = worker.stdin.take().unwrap();
    input.write_all(&body).await.unwrap();
    drop(input);

    let checkpoint = timeout(Duration::from_secs(120), async {
        loop {
            let bytes = tokio::fs::read(&path).await.unwrap();
            let journal: Journal = serde_json::from_slice(&bytes).unwrap();
            if let Some(receipt) = journal.operations.get(&operation.id) {
                assert_eq!(receipt.status, "Running", "{receipt:?}");
                if receipt
                    .result
                    .as_ref()
                    .and_then(|result| result["steps"].as_array())
                    .is_some_and(|steps| steps.iter().any(|value| value == step))
                {
                    break journal;
                }
            }
            assert!(worker.try_wait().unwrap().is_none());
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("restore did not reach the crash checkpoint");
    worker.kill().await.unwrap();

    let workspace = checkpoint.backup_recovery[&operation.id]
        .workspace
        .as_ref()
        .unwrap();
    let workspace = syscraft_agent::backup::coordinator::root()
        .join("workspaces")
        .join(workspace);
    let reopened = Store::open(source.token.to_string(), source.identity.clone(), path)
        .await
        .unwrap();
    let recovered = timeout(Duration::from_secs(120), async {
        loop {
            let receipt = Box::pin(submit(reopened.clone(), &body)).await.unwrap();
            if receipt.status != "Running" {
                break receipt;
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert!(
        !workspace.exists(),
        "restore workspace survived reconciliation"
    );
    let journal = serde_json::from_slice(
        &tokio::fs::read(reopened.path.as_ref().unwrap())
            .await
            .unwrap(),
    )
    .unwrap();
    (recovered, journal)
}

#[tokio::test]
#[ignore = "only spawned by the disposable restore crash fixture"]
async fn restore_crash_worker() {
    use std::io::Read;
    let Ok(path) = std::env::var("SYSCRAFT_TEST_RESTORE_JOURNAL") else {
        return;
    };
    assert_eq!(
        std::env::var("SYSCRAFT_DATABASE_INSTANCE_TEST").unwrap(),
        "disposable-nested-engine"
    );
    let mut body = Vec::new();
    std::io::stdin().read_to_end(&mut body).unwrap();
    let operation: Operation = serde_json::from_slice(&body).unwrap();
    let store = Store::open("a".repeat(64), operation.server_identity, path.into())
        .await
        .unwrap();
    let receipt = Box::pin(syscraft_agent::mutations::submit(store.clone(), &body))
        .await
        .unwrap();
    assert_eq!(receipt.status, "Running");
    loop {
        {
            let journal = store.journal.lock().await;
            let receipt = &journal.operations[&operation.id];
            assert_eq!(receipt.status, "Running", "{receipt:?}");
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}
