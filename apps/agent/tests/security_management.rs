//! Only run against the disposable nested Docker engine from ops/testing/security.sh.
use ferrix_agent::{
    hosting::component,
    operations::*,
    security::management::{Command, Spec, execute, managed_observation},
};

fn operation(store: &Store, server: &str, request: Command) -> Operation {
    Operation {
        id: uuid::Uuid::new_v4().to_string(),
        resource_id: component(server, "security"),
        project_id: server.into(),
        server_identity: store.identity.clone(),
        docker_id: None,
        request: Action::SecurityOperation {
            spec: Box::new(Spec {
                server_id: server.into(),
                request,
            }),
        },
    }
}
async fn run(store: &Store, op: &Operation) {
    store.journal.lock().await.operations.insert(
        op.id.clone(),
        Receipt {
            operation_kind: None,
            id: op.id.clone(),
            resource_id: op.resource_id.clone(),
            status: "Running".into(),
            progress: 0,
            code: None,
            docker_id: None,
            digest: None,
            manual_intervention: false,
            fingerprint: "fixture".into(),
            result: None,
        },
    );
    let Action::SecurityOperation { spec } = &op.request else {
        panic!()
    };
    let result = execute(store, op, spec).await;
    result.unwrap();
}
#[tokio::test]
#[ignore = "requires disposable nested engine"]
async fn installs_private_service_and_removes_only_ferrix_decisions() {
    assert_eq!(
        std::env::var("FERRIX_SECURITY_TEST").unwrap(),
        "disposable-nested-engine"
    );
    let directory = std::env::temp_dir().join(format!("ferrix-security-{}", uuid::Uuid::new_v4()));
    let store = Store::open(
        "a".repeat(64),
        "security-fixture".into(),
        directory.join("journal.json"),
    )
    .await
    .unwrap();
    let server = uuid::Uuid::new_v4().to_string();
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Install {
                bouncer_key: ferrix_agent::backup::models::Secret("b".repeat(64)),
            },
        ),
    )
    .await;
    let observed = managed_observation(&store, &server).await.unwrap();
    assert_eq!(observed["lapi"], true);
    let block = operation(
        &store,
        &server,
        Command::Block {
            target: "192.0.2.18".into(),
            seconds: 300,
            reason: "isolated test".into(),
            acknowledge_broad: false,
        },
    );
    run(&store, &block).await;
    assert!(
        managed_observation(&store, &server)
            .await
            .unwrap()
            .to_string()
            .contains("192.0.2.18")
    );
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Remove {
                decision_operation: block.id,
            },
        ),
    )
    .await;
    assert!(
        !managed_observation(&store, &server).await.unwrap()["alerts"]
            .to_string()
            .contains("192.0.2.18")
    );
    let docker = ferrix_agent::docker::connect().unwrap();
    let owned = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(&server, "security"))
        .unwrap()
        .clone();
    let container = docker
        .inspect_container(&owned.docker_id, None)
        .await
        .unwrap();
    assert!(
        container
            .host_config
            .unwrap()
            .port_bindings
            .unwrap_or_default()
            .is_empty()
    );
}
