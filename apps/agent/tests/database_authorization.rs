use serde_json::json;
use syscraft_agent::{
    error::ApiError,
    mutations,
    operations::{Receipt, Store},
};
#[tokio::test]
async fn recovery_capabilities_cannot_clear_another_instances_or_another_actions_intervention_lock()
{
    let root = std::path::PathBuf::from(format!(
        "/tmp/syscraft-database-authorization-{}",
        uuid::Uuid::new_v4()
    ));
    let store = Store::open(
        "a".repeat(64),
        "authorization-test".into(),
        root.join("journal.json"),
    )
    .await
    .unwrap();
    let instance = uuid::Uuid::new_v4().to_string();
    let original = uuid::Uuid::new_v4().to_string();
    {
        let mut journal = store.journal.lock().await;
        journal.operations.insert(
            original.clone(),
            Receipt {
                operation_kind: Some("database_rotate_password".into()),
                id: original.clone(),
                resource_id: instance.clone(),
                status: "Interrupted".into(),
                progress: 20,
                code: Some("operation_timeout".into()),
                docker_id: None,
                digest: None,
                manual_intervention: true,
                fingerprint: "recorded-intent".into(),
                result: None,
            },
        );
        store.save(&journal).await.unwrap();
    }
    let request = |resource: &str, mutation: serde_json::Value| json!({"id":uuid::Uuid::new_v4().to_string(),"resource_id":resource,"project_id":resource,"server_identity":"authorization-test","docker_id":null,"request":{"action":"database_operation","spec":{"command":"recover","recovery_of":original,"configuration":{"engine":"mariadb","version":"11.8","cpu_cores":1,"memory_mib":512,"max_connections":50},"admin_password":"a".repeat(64),"monitor_password":"b".repeat(64),"bootstrap_password":null,"acknowledge_dependencies":false,"mutation":mutation}}});
    let mutation = json!({"kind":"rotate_password","id":uuid::Uuid::new_v4().to_string(),"username":"application_user","host":"%","acknowledge_wildcard":true,"password":"c".repeat(64),"website":null});
    let other = uuid::Uuid::new_v4().to_string();
    assert!(matches!(
        mutations::submit(
            store.clone(),
            &serde_json::to_vec(&request(&other, mutation)).unwrap()
        )
        .await,
        Err(ApiError::Forbidden)
    ));
    let different_action = json!({"kind":"permissions","database_id":uuid::Uuid::new_v4().to_string(),"user_id":uuid::Uuid::new_v4().to_string(),"policy":{"engine":"mariadb","privileges":["SELECT"]}});
    assert!(matches!(
        mutations::submit(
            store.clone(),
            &serde_json::to_vec(&request(&instance, different_action)).unwrap()
        )
        .await,
        Err(ApiError::Forbidden)
    ));
    assert!(store.journal.lock().await.operations[&original].manual_intervention);
    drop(store);
    tokio::fs::remove_dir_all(root).await.unwrap();
}
