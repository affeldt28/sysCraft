use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use syscraft_agent::routes::router;
use tower::ServiceExt;

async fn request(path: &str, token: Option<&str>) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(path);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = router("a".repeat(64))
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn health_is_public_and_uses_package_version() {
    let (status, body) = request("/health", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "status": "healthy", "service": "syscraft-agent", "version": env!("CARGO_PKG_VERSION") })
    );
}

#[tokio::test]
async fn status_requires_correct_token() {
    for token in [None, Some("wrong")] {
        let (status, body) = request("/api/v1/status", token).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["error"]["code"], "unauthorized");
    }
    let (status, body) = request("/api/v1/status", Some(&"a".repeat(64))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "api_version": "v1", "status": "healthy", "service": "syscraft-agent", "version": env!("CARGO_PKG_VERSION"), "identity":"syscraft-local" })
    );
}

#[tokio::test]
async fn unknown_routes_use_json_errors() {
    let (status, body) = request("/unknown", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
}

#[tokio::test]
async fn monitoring_is_authenticated_and_unscoped_mutations_are_rejected() {
    for path in [
        "/api/v1/security",
        "/api/v1/system/info",
        "/api/v1/system/metrics",
        "/api/v1/system/disks",
        "/api/v1/system/services",
        "/api/v1/docker/containers",
    ] {
        let (status, _) = request(path, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    let app = router("a".repeat(64));
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/docker/containers")
                .header("Authorization", format!("Bearer {}", "a".repeat(64)))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert!(response.headers().contains_key("x-request-id"));
}

#[tokio::test]
async fn unavailable_docker_does_not_crash_the_agent() {
    assert!(matches!(
        syscraft_agent::docker::connect_at("/tmp/syscraft-nonexistent-test-daemon.sock"),
        Err(syscraft_agent::error::ApiError::DockerUnavailable)
    ));
}

#[tokio::test]
async fn system_information_is_real_and_serializable() {
    let monitor = syscraft_agent::monitor::Monitor::start();
    for _ in 0..40 {
        if monitor.read("info").is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    let info = monitor.read("info").unwrap();
    assert!(info["logical_cpus"].as_u64().unwrap() > 0);
    assert_eq!(info["architecture"], std::env::consts::ARCH);
    let metrics = monitor.read("metrics").unwrap();
    assert!(metrics["timestamp"].as_u64().unwrap() > 0);
    assert!(
        metrics["memory_percent"]
            .as_f64()
            .is_some_and(|value| (0.0..=100.0).contains(&value))
    );
}

#[tokio::test]
async fn website_observation_requires_authentication_and_valid_ownership() {
    let path = format!("/api/v1/websites/{}", uuid::Uuid::new_v4());
    assert_eq!(request(&path, None).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        request(&path, Some(&"a".repeat(64))).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request("/api/v1/websites/invalid", Some(&"a".repeat(64)))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn proxy_observation_is_private_and_does_not_adopt_external_resources() {
    let path = format!("/api/v1/proxy/{}", uuid::Uuid::new_v4());
    assert_eq!(request(&path, None).await.0, StatusCode::UNAUTHORIZED);
    let (status, value) = request(&path, Some(&"a".repeat(64))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(value["installed"], false);
    assert_eq!(
        request("/api/v1/proxy/invalid", Some(&"a".repeat(64)))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn rotation_accepts_only_current_and_unexpired_previous_transport_credentials() {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let current = "a".repeat(64);
    let previous = "b".repeat(64);
    for expired in [false, true] {
        let deadline = if expired { now - 1 } else { now + 30 };
        let created = if expired { now - 60 } else { now };
        let token = syscraft_agent::auth::PreviousToken::parse(
            previous.clone(),
            &deadline.to_string(),
            &current,
            created,
        )
        .unwrap();
        let store =
            syscraft_agent::operations::Store::new(current.clone(), "rotation-fixture".into())
                .with_previous_token(Some(token));
        let app = syscraft_agent::routes::router_with_store(
            current.clone(),
            "rotation-fixture".into(),
            store,
        );
        for (supplied, permitted) in [
            (&current, true),
            (&previous, !expired),
            (&"c".repeat(64), false),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/v1/status")
                        .header("authorization", format!("Bearer {supplied}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                response.status(),
                if permitted {
                    StatusCode::OK
                } else {
                    StatusCode::UNAUTHORIZED
                }
            );
        }
    }
}

#[tokio::test]
async fn website_file_management_enforces_auth_isolation_and_path_safety() {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    use std::collections::BTreeMap;

    let token = "a".repeat(64);
    let identity = "files-test-agent".to_string();
    let store = syscraft_agent::operations::Store::new(token.clone(), identity.clone());
    let site_a = uuid::Uuid::new_v4().to_string();
    let site_b = uuid::Uuid::new_v4().to_string();

    let tmp_root =
        std::env::temp_dir().join(format!("syscraft-api-files-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(tmp_root.join(&site_a)).unwrap();
    std::fs::create_dir_all(tmp_root.join(&site_b)).unwrap();
    std::fs::write(tmp_root.join(&site_b).join("b-secret.txt"), "site-b-only").unwrap();

    // Seed site_a only into the agent journal (leave site_b unowned/absent or separate)
    {
        let mut j = store.journal.lock().await;
        j.websites.insert(
            site_a.clone(),
            syscraft_agent::hosting::WebsiteRecord {
                restore_pending: false,
                recovery_backend: None,
                deployment: None,
                managed_database: None,
                server_id: uuid::Uuid::new_v4().to_string(),
                hostnames: vec!["site-a.example.test".into()],
                tls_hosts: std::collections::BTreeSet::new(),
                redirects: BTreeMap::new(),
                redirect_destinations: BTreeMap::new(),
                primary_https: false,
                route_protection: None,
                backend_target: None,
                runtime: syscraft_agent::hosting::Runtime {
                    r#type: "wordpress".into(),
                    version_policy: "stable".into(),
                    php: syscraft_agent::hosting::Php {
                        version: "8.4".into(),
                        memory_mib: 128,
                        upload_mib: 64,
                        execution_seconds: 60,
                        opcache: true,
                    },
                    cpu_cores: 1.0,
                    memory_mib: 512,
                    restart_policy: "unless-stopped".into(),
                    github: None,
                    git: None,
                },
                steps: Vec::new(),
                desired: "running".into(),
                wordpress: None,
                deleted: false,
                retained_data: false,
                retained_database: false,
            },
        );
    }

    unsafe {
        std::env::set_var("SYSCRAFT_WEBSITE_FILES_ROOT", &tmp_root);
    }
    let app = syscraft_agent::routes::router_with_store(token.clone(), identity.clone(), store);

    // 1. Unauthenticated request rejected
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/websites/{site_a}/files"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. Cross-website / unknown site rejected
    let cross_site = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/websites/{site_b}/files?op=read&path=b-secret.txt"
                ))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_site.status(), StatusCode::NOT_FOUND);

    // 3. Path traversal rejected
    let traversal = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/websites/{site_a}/files?op=read&path=../{site_b}/b-secret.txt"
                ))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(traversal.status(), StatusCode::BAD_REQUEST);

    // 4. Mutation without capability signature rejected
    let unsigned_body = serde_json::to_vec(&json!({
        "action": "write_text",
        "path": "hello.txt",
        "content": "world"
    }))
    .unwrap();
    let unsigned = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/websites/{site_a}/files"))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::from(unsigned_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsigned.status(), StatusCode::FORBIDDEN);

    // 5. Capability-signed write & authenticated read round-trip succeeds
    let expires = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 30)
        .to_string();
    let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes()).unwrap();
    mac.update(format!("{expires}\n{identity}\n").as_bytes());
    mac.update(&unsigned_body);
    let sig: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let write_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/v1/websites/{site_a}/files"))
                .header("authorization", format!("Bearer {token}"))
                .header("x-syscraft-expires", &expires)
                .header("x-syscraft-capability", &sig)
                .body(Body::from(unsigned_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(write_res.status(), StatusCode::OK);

    let read_res = app
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/websites/{site_a}/files?op=read&path=hello.txt"
                ))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read_res.status(), StatusCode::OK);
    let body_bytes = read_res.into_body().collect().await.unwrap().to_bytes();
    let parsed: Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(parsed["content"], "world");

    unsafe {
        std::env::remove_var("SYSCRAFT_WEBSITE_FILES_ROOT");
    }
    let _ = std::fs::remove_dir_all(tmp_root);
}
