//! Only run against the disposable nested Docker engine from ops/testing/security.sh.
use syscraft_agent::{
    hosting::component,
    operations::*,
    security::management::{Command, Spec, managed_observation},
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
    record_operation(store, op).await;
    let result = syscraft_agent::mutations::execute(store, op).await;
    if result.is_err() {
        use futures_util::StreamExt;
        let docker = syscraft_agent::docker::connect().unwrap();
        if let Some(engine) = store
            .journal
            .lock()
            .await
            .resources
            .get(&component(&op.project_id, "security"))
            .cloned()
        {
            let diagnostic = docker
                .create_exec(
                    &engine.docker_id,
                    bollard::exec::CreateExecOptions::<String> {
                        attach_stdout: Some(true),
                        attach_stderr: Some(true),
                        cmd: Some(vec!["/usr/local/bin/crowdsec".into(), "-t".into()]),
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
            if let bollard::exec::StartExecResults::Attached { mut output, .. } =
                docker.start_exec(&diagnostic.id, None).await.unwrap()
            {
                while let Some(Ok(frame)) = output.next().await {
                    let text = String::from_utf8_lossy(frame.as_ref())
                        .replace(&"d".repeat(64), "[REDACTED]");
                    eprintln!(
                        "fixture validation: {}",
                        text.chars().take(2048).collect::<String>()
                    );
                }
            }
            let mut logs = docker.logs(
                &engine.docker_id,
                Some(bollard::query_parameters::LogsOptions {
                    stdout: true,
                    stderr: true,
                    tail: "30".into(),
                    ..Default::default()
                }),
            );
            let mut bytes = vec![];
            while let Some(Ok(frame)) = logs.next().await {
                if bytes.len() + frame.as_ref().len() > 16384 {
                    break;
                }
                bytes.extend_from_slice(frame.as_ref());
            }
            let safe = String::from_utf8_lossy(&bytes)
                .replace(&"d".repeat(64), "[REDACTED]")
                .replace(&"b".repeat(64), "[REDACTED]");
            for line in safe.lines().filter(|line| {
                line.to_lowercase().contains("error") || line.to_lowercase().contains("fatal")
            }) {
                eprintln!("fixture engine error: {line}");
            }
        }
        eprintln!(
            "operation steps={:?}",
            store
                .journal
                .lock()
                .await
                .operations
                .get(&op.id)
                .and_then(|r| r.result.as_ref())
        );
    }
    result.unwrap();
    let mut journal = store.journal.lock().await;
    let receipt = journal.operations.get_mut(&op.id).unwrap();
    receipt.status = "Succeeded".into();
    receipt.progress = 100;
    store.save(&journal).await.unwrap();
}
async fn submit_and_wait(store: &Store, op: &Operation) {
    syscraft_agent::mutations::submit(store.clone(), &serde_json::to_vec(op).unwrap())
        .await
        .unwrap();
    for _ in 0..120 {
        let receipt = store
            .journal
            .lock()
            .await
            .operations
            .get(&op.id)
            .unwrap()
            .clone();
        if receipt.status != "Running" {
            assert_eq!(
                receipt.status, "Succeeded",
                "verified operation failed: {:?}",
                receipt.code
            );
            return;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    panic!("bounded operation did not complete");
}
async fn record_operation(store: &Store, op: &Operation) {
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
}
#[tokio::test]
#[ignore = "requires disposable nested engine"]
async fn installs_private_service_and_removes_only_syscraft_decisions() {
    assert_eq!(
        std::env::var("SYSCRAFT_SECURITY_TEST").unwrap(),
        "disposable-nested-engine"
    );
    let directory =
        std::env::temp_dir().join(format!("syscraft-security-{}", uuid::Uuid::new_v4()));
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
                bouncer_key: syscraft_agent::backup::models::Secret("b".repeat(64)),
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
        !managed_observation(&store, &server).await.unwrap()["decisions"]
            .to_string()
            .contains("192.0.2.18")
    );
    let docker = syscraft_agent::docker::connect().unwrap();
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
    cleanup(&store).await;
}

async fn output(docker: &bollard::Docker, id: &str, args: Vec<String>) -> String {
    use futures_util::StreamExt;
    let exec = docker
        .create_exec(
            id,
            bollard::exec::CreateExecOptions::<String> {
                attach_stdout: Some(true),
                cmd: Some(args),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let bollard::exec::StartExecResults::Attached { mut output, .. } =
        docker.start_exec(&exec.id, None).await.unwrap()
    else {
        panic!()
    };
    let mut bytes = vec![];
    while let Some(frame) = output.next().await {
        bytes.extend_from_slice(frame.unwrap().as_ref());
        assert!(bytes.len() < 1048576);
    }
    assert_eq!(
        docker.inspect_exec(&exec.id).await.unwrap().exit_code,
        Some(0)
    );
    String::from_utf8(bytes).unwrap()
}
#[tokio::test]
#[ignore = "requires disposable nested engine"]
async fn traefik_enforces_decisions_and_ignores_spoofed_forwarding() {
    assert_eq!(
        std::env::var("SYSCRAFT_SECURITY_TEST").unwrap(),
        "disposable-nested-engine"
    );
    let directory =
        std::env::temp_dir().join(format!("syscraft-security-{}", uuid::Uuid::new_v4()));
    let store = Store::open(
        "a".repeat(64),
        "enforcement-fixture".into(),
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
                bouncer_key: syscraft_agent::backup::models::Secret("d".repeat(64)),
            },
        ),
    )
    .await;
    let http = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let http_port = http.local_addr().unwrap().port();
    let https = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let https_port = https.local_addr().unwrap().port();
    drop((http, https));
    let owner = operation(
        &store,
        &server,
        Command::Block {
            target: "192.0.2.1".into(),
            seconds: 60,
            reason: "unused".into(),
            acknowledge_broad: false,
        },
    );
    syscraft_agent::proxy::ensure(
        &store,
        &owner,
        &server,
        &syscraft_agent::proxy::Settings {
            http_port,
            https_port,
            access_logs: true,
            acme: None,
        },
    )
    .await
    .unwrap();
    let mut proxy_ready = false;
    for _ in 0..20 {
        if syscraft_agent::proxy::inspect(&store, &server)
            .await
            .unwrap()["version"]
            .is_string()
        {
            proxy_ready = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        proxy_ready,
        "Traefik management API must be ready before applying routes"
    );
    let site = uuid::Uuid::new_v4().to_string();
    let runtime:syscraft_agent::hosting::Runtime=serde_json::from_value(serde_json::json!({"type":"wordpress","version_policy":"stable","php":{"version":"8.4","memory_mib":128,"upload_mib":64,"execution_seconds":120,"opcache":true},"cpu_cores":1.0,"memory_mib":512,"restart_policy":"unless-stopped"})).unwrap();
    let salts = [
        "AUTH_KEY",
        "SECURE_AUTH_KEY",
        "LOGGED_IN_KEY",
        "NONCE_KEY",
        "AUTH_SALT",
        "SECURE_AUTH_SALT",
        "LOGGED_IN_SALT",
        "NONCE_SALT",
    ]
    .into_iter()
    .map(|name| (name.to_string(), "f".repeat(64)))
    .collect();
    let spec = syscraft_agent::hosting::WebsiteSpec {
        refresh_image: false,
        restore: None,
        clone_source: None,
        staging_safety: None,
        route_protection: None,
        github_token: None,
        managed_database: None,
        server_id: server.clone(),
        title: "Security fixture".into(),
        hostnames: vec!["security-fixture.invalid".into()],
        runtime,
        secrets: syscraft_agent::hosting::Secrets {
            database_password: "e".repeat(64),
            admin_password: "SysCraft-fixture-password-2026".into(),
            admin_username: "syscraft_admin".into(),
            admin_email: "admin@security-fixture.invalid".into(),
            language: "en_US".into(),
            salts,
        },
        database_root_password: "c".repeat(64),
        command: "deploy".into(),
        domain_change: None,
        wordpress_command: None,
        slug: None,
        purge_data: false,
        purge_database: false,
        acknowledge_no_backup: false,
    };
    let website = Operation {
        id: uuid::Uuid::new_v4().to_string(),
        resource_id: site.clone(),
        project_id: site.clone(),
        server_identity: store.identity.clone(),
        docker_id: None,
        request: Action::WebsiteOperation {
            spec: Box::new(spec),
        },
    };
    run(&store, &website).await;
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Configure {
                policy: Box::new(syscraft_agent::security::policy::Policy {
                    name: "Basic".into(),
                    remediation: true,
                    appsec: "disabled".into(),
                    failure_policy: "closed".into(),
                    remediation_exclusions: vec![],
                    detection_allowlist: vec![],
                    administration_networks: vec![],
                    route_allowlist: vec![],
                    secure_headers: true,
                    rate_average: 0,
                    rate_burst: 0,
                    trusted_proxy_networks: vec![],
                }),
                expected_revision: 0,
                exclusions: vec![],
                protected_sites: vec![],
                protect_all: true,
                acknowledge_restart: true,
                bouncer_key: syscraft_agent::backup::models::Secret("d".repeat(64)),
            },
        ),
    )
    .await;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap();
    let url = format!("http://127.0.0.1:{http_port}/");
    let baseline = client
        .get(&url)
        .header("Host", "security-fixture.invalid")
        .send()
        .await
        .unwrap()
        .status();
    assert!(
        baseline.is_success() || baseline.is_redirection(),
        "WordPress must actually respond before enforcement tests"
    );
    let docker = syscraft_agent::docker::connect().unwrap();
    let proxy = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(&server, "proxy"))
        .unwrap()
        .clone();
    let logs = output(
        &docker,
        &proxy.docker_id,
        vec!["cat".into(), "/var/log/syscraft/access.json".into()],
    )
    .await;
    let log: serde_json::Value = serde_json::from_str(logs.lines().last().unwrap()).unwrap();
    let address: std::net::IpAddr = log["ClientHost"].as_str().unwrap().parse().unwrap();
    let target = address.to_canonical().to_string();
    let ban = operation(
        &store,
        &server,
        Command::Block {
            target: target.clone(),
            seconds: 120,
            reason: "enforcement test".into(),
            acknowledge_broad: false,
        },
    );
    run(&store, &ban).await;
    let mut blocked = false;
    for _ in 0..30 {
        let status = client
            .get(&url)
            .header("Host", "security-fixture.invalid")
            .header("X-Forwarded-For", "198.51.100.9")
            .send()
            .await
            .unwrap()
            .status();
        if status.as_u16() == 403 {
            blocked = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        blocked,
        "a forged forwarding header must not bypass the source-IP ban"
    );
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Remove {
                decision_operation: ban.id,
            },
        ),
    )
    .await;
    let mut restored = false;
    for _ in 0..30 {
        if client
            .get(&url)
            .header("Host", "security-fixture.invalid")
            .send()
            .await
            .unwrap()
            .status()
            == baseline
        {
            restored = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(restored);
    let gateway = address.to_canonical();
    let gateway_net = format!("{gateway}/{}", if gateway.is_ipv4() { 32 } else { 128 });
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Configure {
                policy: Box::new(syscraft_agent::security::policy::Policy {
                    name: "Standard".into(),
                    remediation: true,
                    appsec: "blocking".into(),
                    failure_policy: "closed".into(),
                    remediation_exclusions: vec![],
                    detection_allowlist: vec![],
                    administration_networks: vec![],
                    route_allowlist: vec![],
                    secure_headers: true,
                    rate_average: 100,
                    rate_burst: 200,
                    trusted_proxy_networks: vec![gateway_net, "198.51.100.0/24".into()],
                }),
                expected_revision: 1,
                exclusions: vec![],
                protected_sites: vec![],
                protect_all: true,
                acknowledge_restart: true,
                bouncer_key: syscraft_agent::backup::models::Secret("d".repeat(64)),
            },
        ),
    )
    .await;
    let forwarded = "invalid-forwarded-hop, 2001:db8::123, 198.51.100.9";
    let login = client
        .get(format!("{url}wp-login.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", forwarded)
        .send()
        .await
        .unwrap();
    assert_eq!(login.status().as_u16(), 200);
    let login = client
        .post(format!("{url}wp-login.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", forwarded)
        .header("Cookie", "wordpress_test_cookie=WP%20Cookie%20check")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body("log=syscraft_admin&pwd=SysCraft-fixture-password-2026&wp-submit=Log+In&testcookie=1")
        .send()
        .await
        .unwrap();
    assert!(
        login.status().is_redirection(),
        "legitimate administrator login must work through AppSec"
    );
    let cookies = login
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|h| h.to_str().ok())
        .filter_map(|h| h.split(';').next())
        .collect::<Vec<_>>()
        .join("; ");
    for path in [
        "wp-admin/",
        "wp-admin/plugins.php",
        "wp-admin/themes.php",
        "?rest_route=/",
    ] {
        let response = client
            .get(format!("{url}{path}"))
            .header("Host", format!("security-fixture.invalid:{http_port}"))
            .header("X-Forwarded-For", forwarded)
            .header("Cookie", &cookies)
            .send()
            .await
            .unwrap();
        assert_eq!(
            response.status().as_u16(),
            200,
            "legitimate WordPress workflow {path} must remain accessible"
        );
    }
    let inband = client
        .get(format!("{url}syscraft-disposable-security-test.env"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", "2001:db8::126, 198.51.100.9")
        .send()
        .await
        .unwrap();
    assert_eq!(
        inband.status().as_u16(),
        403,
        "the installed environment-file rule must block inside this disposable fixture"
    );
    let large_post = client
        .post(format!("{url}wp-login.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", forwarded)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!(
            "log=syscraft_admin&pwd=SysCraft-fixture-password-2026&fixture={}",
            "a".repeat(1024 * 1024)
        ))
        .send()
        .await
        .unwrap();
    assert!(
        large_post.status().is_success() || large_post.status().is_redirection(),
        "a legitimate one-MiB form submission must pass AppSec"
    );
    let media_page = client
        .get(format!("{url}wp-admin/media-new.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", forwarded)
        .header("Cookie", &cookies)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let nonce = media_page
        .split("\"_wpnonce\":\"")
        .nth(1)
        .and_then(|part| part.split('"').next())
        .or_else(|| {
            media_page
                .split("name=\"_wpnonce\" value=\"")
                .nth(1)
                .and_then(|part| part.split('"').next())
        })
        .expect("the legitimate upload page must supply a nonce");
    let boundary = "syscraft-disposable-media-boundary";
    let mut media = format!("--{boundary}\r\nContent-Disposition: form-data; name=\"action\"\r\n\r\nupload-attachment\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"_wpnonce\"\r\n\r\n{nonce}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"async-upload\"; filename=\"security-pixel.png\"\r\nContent-Type: image/png\r\n\r\n").into_bytes();
    media.extend_from_slice(include_bytes!("fixtures/security-pixel.png"));
    media.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let upload = client
        .post(format!("{url}wp-admin/async-upload.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", forwarded)
        .header("Cookie", &cookies)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(media)
        .send()
        .await
        .unwrap();
    assert_eq!(
        upload.status().as_u16(),
        200,
        "legitimate media upload must reach WordPress"
    );
    let uploaded: serde_json::Value = upload.json().await.unwrap();
    assert_eq!(
        uploaded["success"], true,
        "WordPress must accept the uploaded PNG"
    );
    let appsec_test = client
        .get(format!("{url}crowdsec-test-NtktlJHV4TfBSK3wvlhiOBnl"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", "2001:db8::125, 198.51.100.9")
        .send()
        .await
        .unwrap();
    assert_ne!(
        appsec_test.status().as_u16(),
        500,
        "the out-of-band test must not break the request pipeline"
    );
    let mut detected = false;
    for _ in 0..15 {
        let observed = managed_observation(&store, &server).await.unwrap();
        if observed["alerts"].as_array().unwrap().iter().any(|alert| {
            alert["scenario"] == "crowdsecurity/http-generic-test"
                && alert["source"] == "2001:db8::125"
        }) {
            detected = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        detected,
        "native AppSec alerts must report the effective multi-hop IPv6 client"
    );
    let ipv6 = operation(
        &store,
        &server,
        Command::Block {
            target: "2001:db8::123".into(),
            seconds: 120,
            reason: "trusted IPv6 test".into(),
            acknowledge_broad: false,
        },
    );
    run(&store, &ipv6).await;
    let mut ipv6_blocked = false;
    for _ in 0..30 {
        if client
            .get(format!("{url}wp-login.php"))
            .header("Host", format!("security-fixture.invalid:{http_port}"))
            .header("X-Forwarded-For", forwarded)
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
            == 403
        {
            ipv6_blocked = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        ipv6_blocked,
        "trusted multi-hop forwarding must resolve the banned IPv6 client"
    );
    let other = client
        .get(format!("{url}wp-login.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", "2001:db8::124, 198.51.100.9")
        .send()
        .await
        .unwrap();
    assert_eq!(other.status().as_u16(), 200);
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Remove {
                decision_operation: ipv6.id,
            },
        ),
    )
    .await;
    let proxy = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(&server, "proxy"))
        .unwrap()
        .clone();
    syscraft_agent::docker::connect()
        .unwrap()
        .restart_container(
            &proxy.docker_id,
            None::<bollard::query_parameters::RestartContainerOptions>,
        )
        .await
        .unwrap();
    let mut available = false;
    for _ in 0..30 {
        if client
            .get(format!("{url}wp-login.php"))
            .header("Host", format!("security-fixture.invalid:{http_port}"))
            .header("X-Forwarded-For", "2001:db8::124, 198.51.100.9")
            .send()
            .await
            .is_ok_and(|response| response.status().as_u16() == 200)
        {
            available = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        available,
        "protected WordPress must recover after an independent Traefik restart"
    );
    let docker = syscraft_agent::docker::connect().unwrap();
    fixture_exec(
        &docker,
        &proxy.docker_id,
        vec![
            "/bin/busybox".into(),
            "truncate".into(),
            "-s".into(),
            "67108865".into(),
            "/var/log/syscraft/access.json".into(),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    syscraft_agent::security::maintenance::rotate(&store, &server)
        .await
        .unwrap();
    let old_size = fixture_exec(
        &docker,
        &proxy.docker_id,
        vec![
            "/bin/busybox".into(),
            "stat".into(),
            "-c".into(),
            "%s".into(),
            "/var/log/syscraft/access.previous.json".into(),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    assert_eq!(old_size.trim(), "67108865");
    let mut reopened = false;
    for _ in 0..10 {
        client
            .get(format!("{url}wp-login.php"))
            .header("Host", format!("security-fixture.invalid:{http_port}"))
            .header("X-Forwarded-For", "2001:db8::124, 198.51.100.9")
            .send()
            .await
            .unwrap();
        if let Ok(size) = fixture_exec(
            &docker,
            &proxy.docker_id,
            vec![
                "/bin/busybox".into(),
                "stat".into(),
                "-c".into(),
                "%s".into(),
                "/var/log/syscraft/access.json".into(),
            ],
            vec![],
            None,
        )
        .await
            && size
                .trim()
                .parse::<u64>()
                .is_ok_and(|n| n > 0 && n < 67108864)
        {
            reopened = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert!(
        reopened,
        "supported USR1 rotation must reopen the log without stopping protected WordPress"
    );
    let engine = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(&server, "security"))
        .unwrap()
        .clone();
    let acquisition_before = fixture_exec(
        &docker,
        &engine.docker_id,
        vec![
            "/bin/cat".into(),
            "/etc/crowdsec/acquis.d/syscraft-appsec.yaml".into(),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    let unrelated = docker.create_network(serde_json::from_value(serde_json::json!({"Name":format!("external-fixture-{}",uuid::Uuid::new_v4()),"Driver":"bridge"})).unwrap()).await.unwrap();
    docker
        .connect_network(
            &unrelated.id,
            serde_json::from_value(serde_json::json!({"Container":proxy.docker_id})).unwrap(),
        )
        .await
        .unwrap();
    let previous = store
        .journal
        .lock()
        .await
        .security_configuration
        .get(&server)
        .unwrap()
        .clone();
    let mut proposed = previous.policy.clone();
    proposed.appsec = "disabled".into();
    let rejected = operation(
        &store,
        &server,
        Command::Configure {
            policy: Box::new(proposed),
            expected_revision: previous.revision,
            exclusions: previous.exclusions.clone(),
            protected_sites: previous.protected_sites.clone(),
            protect_all: previous.protect_all,
            acknowledge_restart: true,
            bouncer_key: syscraft_agent::backup::models::Secret("d".repeat(64)),
        },
    );
    record_operation(&store, &rejected).await;
    assert!(
        syscraft_agent::mutations::execute(&store, &rejected)
            .await
            .is_err(),
        "an unknown network attachment must prevent replacement"
    );
    assert_eq!(
        store
            .journal
            .lock()
            .await
            .security_configuration
            .get(&server)
            .unwrap()
            .revision,
        previous.revision
    );
    let acquisition_after = fixture_exec(
        &docker,
        &engine.docker_id,
        vec![
            "/bin/cat".into(),
            "/etc/crowdsec/acquis.d/syscraft-appsec.yaml".into(),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        acquisition_after, acquisition_before,
        "failed replacement must restore CrowdSec acquisition as well as Traefik"
    );
    assert!(
        docker
            .inspect_network(
                &unrelated.id,
                None::<bollard::query_parameters::InspectNetworkOptions>
            )
            .await
            .is_ok(),
        "rollback must preserve external resources"
    );
    docker
        .disconnect_network(
            &unrelated.id,
            serde_json::from_value(serde_json::json!({"Container":proxy.docker_id,"Force":false}))
                .unwrap(),
        )
        .await
        .unwrap();
    docker.remove_network(&unrelated.id).await.unwrap();
    {
        let mut journal = store.journal.lock().await;
        let receipt = journal.operations.get_mut(&rejected.id).unwrap();
        receipt.status = "Failed".into();
        receipt.operation_kind = Some("security_configure".into());
        receipt.manual_intervention = true;
        store.save(&journal).await.unwrap();
    }
    submit_and_wait(
        &store,
        &operation(
            &store,
            &server,
            Command::Recover {
                recovery_of: rejected.id.clone(),
                bouncer_key: syscraft_agent::backup::models::Secret("d".repeat(64)),
                acknowledge_restart: true,
            },
        ),
    )
    .await;
    assert!(
        !store
            .journal
            .lock()
            .await
            .operations
            .get(&rejected.id)
            .unwrap()
            .manual_intervention
    );
    let journal_path = store.path.clone().unwrap();
    let token = store.token.as_ref().clone();
    let identity = store.identity.clone();
    assert!(
        !std::fs::read_to_string(&journal_path)
            .unwrap()
            .contains(&"d".repeat(64)),
        "bouncer credentials must never enter the recovery journal"
    );
    drop(store);
    let store = Store::open(token, identity, journal_path).await.unwrap();
    let observed = managed_observation(&store, &server).await.unwrap();
    assert_eq!(observed["configuration"]["revision"], previous.revision);
    assert_eq!(observed["configuration"]["policy"]["appsec"], "blocking");
    assert_eq!(observed["health"]["configuration"], "matches");
    assert_eq!(observed["health"]["appsec"], "listening");
    docker
        .stop_container(
            &engine.docker_id,
            None::<bollard::query_parameters::StopContainerOptions>,
        )
        .await
        .unwrap();
    let stopped = syscraft_agent::security::health::observe(&store, &server).await;
    assert_eq!(stopped["appsec"], "unavailable");
    docker
        .start_container(
            &engine.docker_id,
            None::<bollard::query_parameters::StartContainerOptions>,
        )
        .await
        .unwrap();
    let mut listening = false;
    for _ in 0..30 {
        let health = syscraft_agent::security::health::observe(&store, &server).await;
        if health["appsec"] == "listening" {
            listening = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        listening,
        "the native AppSec listener must return after engine restart"
    );

    fixture_exec(
        &docker,
        &engine.docker_id,
        vec![
            "/usr/local/bin/cscli".into(),
            "bouncers".into(),
            "add".into(),
            "external-fixture".into(),
            "--key".into(),
            "f".repeat(64),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    let rotation = operation(
        &store,
        &server,
        Command::RotateKey {
            bouncer_key: syscraft_agent::backup::models::Secret("d".repeat(64)),
            new_bouncer_key: syscraft_agent::backup::models::Secret("e".repeat(64)),
            expected_revision: previous.revision,
            acknowledge_restart: true,
        },
    );
    submit_and_wait(&store, &rotation).await;
    assert!(
        !store
            .journal
            .lock()
            .await
            .security_key_rotation
            .contains_key(&server),
        "success and recovery intent must commit together"
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &"e".repeat(64))
            .await
            .is_ok()
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &"d".repeat(64))
            .await
            .is_err(),
        "the previous key must be revoked"
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &"f".repeat(64))
            .await
            .is_ok(),
        "unrelated bouncer credentials must remain valid"
    );
    let actual = docker
        .inspect_container(&engine.docker_id, None)
        .await
        .unwrap();
    assert!(
        !actual
            .config
            .unwrap()
            .env
            .unwrap_or_default()
            .iter()
            .any(|value| value.starts_with("BOUNCER_KEY_")),
        "new managed services must not retain bootstrap keys in their environment"
    );
    docker
        .restart_container(
            &engine.docker_id,
            None::<bollard::query_parameters::RestartContainerOptions>,
        )
        .await
        .unwrap();
    let mut authenticated = false;
    for _ in 0..30 {
        if syscraft_agent::security::credentials::authenticate(&store, &server, &"e".repeat(64))
            .await
            .is_ok()
        {
            authenticated = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        authenticated,
        "the rotated key must survive CrowdSec restart"
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &"d".repeat(64))
            .await
            .is_err()
    );
    let interrupted = operation(
        &store,
        &server,
        Command::RotateKey {
            bouncer_key: syscraft_agent::backup::models::Secret("e".repeat(64)),
            new_bouncer_key: syscraft_agent::backup::models::Secret("9".repeat(64)),
            expected_revision: previous.revision,
            acknowledge_restart: true,
        },
    );
    record_operation(&store, &interrupted).await;
    {
        let mut journal = store.journal.lock().await;
        let receipt = journal.operations.get_mut(&interrupted.id).unwrap();
        receipt.status = "Interrupted".into();
        receipt.operation_kind = Some("security_rotate_key".into());
        receipt.manual_intervention = true;
        journal
            .security_key_rotation
            .insert(server.clone(), interrupted.id.clone());
        store.save(&journal).await.unwrap();
    }
    fixture_exec(
        &docker,
        &engine.docker_id,
        vec![
            "/usr/local/bin/cscli".into(),
            "bouncers".into(),
            "delete".into(),
            "syscraft".into(),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    fixture_exec(
        &docker,
        &engine.docker_id,
        vec![
            "/usr/local/bin/cscli".into(),
            "bouncers".into(),
            "add".into(),
            "syscraft".into(),
            "--key".into(),
            "9".repeat(64),
        ],
        vec![],
        None,
    )
    .await
    .unwrap();
    let recovery = operation(
        &store,
        &server,
        Command::Recover {
            recovery_of: interrupted.id.clone(),
            bouncer_key: syscraft_agent::backup::models::Secret("e".repeat(64)),
            acknowledge_restart: true,
        },
    );
    submit_and_wait(&store, &recovery).await;
    assert!(
        !store
            .journal
            .lock()
            .await
            .operations
            .get(&interrupted.id)
            .unwrap()
            .manual_intervention
    );
    assert!(
        !store
            .journal
            .lock()
            .await
            .security_key_rotation
            .contains_key(&server)
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &"e".repeat(64))
            .await
            .is_ok()
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &"9".repeat(64))
            .await
            .is_err(),
        "recovery must revoke the uncommitted key"
    );
    let legitimate = client
        .get(format!("{url}wp-login.php"))
        .header("Host", format!("security-fixture.invalid:{http_port}"))
        .header("X-Forwarded-For", "2001:db8::124, 198.51.100.9")
        .send()
        .await
        .unwrap();
    assert_eq!(
        legitimate.status().as_u16(),
        200,
        "recovery must restore authenticated enforcement without blocking legitimate WordPress access"
    );
    assert!(
        !std::fs::read_to_string(store.path.as_ref().unwrap())
            .unwrap()
            .contains(&"e".repeat(64))
    );
    cleanup(&store).await;
}

async fn cleanup(store: &Store) {
    let docker = syscraft_agent::docker::connect().unwrap();
    let resources = store
        .journal
        .lock()
        .await
        .resources
        .values()
        .cloned()
        .collect::<Vec<_>>();
    for owned in resources.iter().filter(|r| r.kind == "container") {
        docker
            .remove_container(
                &owned.docker_id,
                Some(bollard::query_parameters::RemoveContainerOptions {
                    force: true,
                    v: false,
                    ..Default::default()
                }),
            )
            .await
            .unwrap();
    }
    for owned in resources.iter().filter(|r| r.kind == "volume") {
        docker
            .remove_volume(
                &owned.docker_id,
                None::<bollard::query_parameters::RemoveVolumeOptions>,
            )
            .await
            .unwrap();
    }
    for owned in resources.iter().filter(|r| r.kind == "network") {
        docker.remove_network(&owned.docker_id).await.unwrap();
    }
}

async fn fixture_exec(
    docker: &bollard::Docker,
    id: &str,
    argv: Vec<String>,
    _env: Vec<String>,
    _stdin: Option<String>,
) -> Result<String, syscraft_agent::error::ApiError> {
    use futures_util::StreamExt;
    let command = docker
        .create_exec(
            id,
            bollard::exec::CreateExecOptions::<String> {
                cmd: Some(argv),
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let mut bytes = Vec::new();
    if let bollard::exec::StartExecResults::Attached { mut output, .. } =
        docker.start_exec(&command.id, None).await.unwrap()
    {
        while let Some(Ok(frame)) = output.next().await {
            if bytes.len() + frame.as_ref().len() > 16384 {
                return Err(syscraft_agent::error::ApiError::Conflict);
            }
            bytes.extend_from_slice(frame.as_ref());
        }
    }
    if docker.inspect_exec(&command.id).await.unwrap().exit_code != Some(0) {
        return Err(syscraft_agent::error::ApiError::Conflict);
    }
    String::from_utf8(bytes).map_err(|_| syscraft_agent::error::ApiError::Internal)
}

#[tokio::test]
#[ignore = "requires disposable nested engine"]
async fn crowdsec_crash_recovery_invalid_credentials_and_agent_restart() {
    assert_eq!(
        std::env::var("SYSCRAFT_SECURITY_TEST").unwrap(),
        "disposable-nested-engine"
    );
    let directory =
        std::env::temp_dir().join(format!("syscraft-security-crash-{}", uuid::Uuid::new_v4()));
    let journal_path = directory.join("journal.json");
    let token = "a".repeat(64);
    let bouncer_key = "c".repeat(64);
    let wrong_key = "d".repeat(64);
    let store = Store::open(
        token.clone(),
        "security-crash-fixture".into(),
        journal_path.clone(),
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
                bouncer_key: syscraft_agent::backup::models::Secret(bouncer_key.clone()),
            },
        ),
    )
    .await;
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &bouncer_key)
            .await
            .is_ok()
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &wrong_key)
            .await
            .is_err(),
        "invalid bouncer credentials must be rejected by LAPI"
    );
    let decision = operation(
        &store,
        &server,
        Command::Block {
            target: "198.51.100.41".into(),
            seconds: 600,
            reason: "crash recovery test".into(),
            acknowledge_broad: false,
        },
    );
    run(&store, &decision).await;
    let docker = syscraft_agent::docker::connect().unwrap();
    let engine = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(&server, "security"))
        .unwrap()
        .clone();
    docker
        .stop_container(
            &engine.docker_id,
            None::<bollard::query_parameters::StopContainerOptions>,
        )
        .await
        .unwrap();
    let degraded = managed_observation(&store, &server).await.unwrap();
    assert_eq!(
        degraded["lapi"], false,
        "stopped CrowdSec container must report LAPI unavailable"
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &bouncer_key)
            .await
            .is_err(),
        "LAPI authentication must fail while CrowdSec is down"
    );
    docker
        .start_container(
            &engine.docker_id,
            None::<bollard::query_parameters::StartContainerOptions>,
        )
        .await
        .unwrap();
    let mut recovered = false;
    for _ in 0..60 {
        if let Ok(obs) = managed_observation(&store, &server).await
            && obs["lapi"] == true
            && obs["decisions"].to_string().contains("198.51.100.41")
        {
            recovered = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert!(
        recovered,
        "CrowdSec must recover LAPI and persisted decisions after container crash/restart"
    );
    drop(store);
    let reopened = Store::open(token, "security-crash-fixture".into(), journal_path)
        .await
        .unwrap();
    let after_restart = managed_observation(&reopened, &server).await.unwrap();
    assert_eq!(after_restart["lapi"], true);
    assert!(
        after_restart["decisions"]
            .to_string()
            .contains("198.51.100.41")
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&reopened, &server, &bouncer_key)
            .await
            .is_ok(),
        "bouncer credentials must remain verifiable after agent restart"
    );
    run(
        &reopened,
        &operation(
            &reopened,
            &server,
            Command::Remove {
                decision_operation: decision.id,
            },
        ),
    )
    .await;
    cleanup(&reopened).await;
}

#[tokio::test]
#[ignore = "requires disposable nested engine"]
async fn security_volume_recovery_preserves_credentials_and_decisions() {
    assert_eq!(
        std::env::var("SYSCRAFT_SECURITY_TEST").unwrap(),
        "disposable-nested-engine"
    );
    let directory =
        std::env::temp_dir().join(format!("syscraft-security-vol-{}", uuid::Uuid::new_v4()));
    let store = Store::open(
        "a".repeat(64),
        "security-volume-fixture".into(),
        directory.join("journal.json"),
    )
    .await
    .unwrap();
    let server = uuid::Uuid::new_v4().to_string();
    let bouncer_key = "e".repeat(64);
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Install {
                bouncer_key: syscraft_agent::backup::models::Secret(bouncer_key.clone()),
            },
        ),
    )
    .await;
    let initial = managed_observation(&store, &server).await.unwrap();
    assert_eq!(initial["lapi"], true);
    assert_eq!(initial["volumes"].as_array().map(Vec::len), Some(2));
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Block {
                target: "198.51.100.77".into(),
                seconds: 600,
                reason: "volume persistence verification".into(),
                acknowledge_broad: false,
            },
        ),
    )
    .await;
    let docker = syscraft_agent::docker::connect().unwrap();
    let old_engine = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(&server, "security"))
        .unwrap()
        .clone();
    docker
        .remove_container(
            &old_engine.docker_id,
            Some(bollard::query_parameters::RemoveContainerOptions {
                force: true,
                v: false,
                ..Default::default()
            }),
        )
        .await
        .unwrap();
    {
        let mut journal = store.journal.lock().await;
        journal.resources.remove(&component(&server, "security"));
        store.save(&journal).await.unwrap();
    }
    // Re-install against the preserved security-config and security-data volumes.
    run(
        &store,
        &operation(
            &store,
            &server,
            Command::Install {
                bouncer_key: syscraft_agent::backup::models::Secret(bouncer_key.clone()),
            },
        ),
    )
    .await;
    let recovered = managed_observation(&store, &server).await.unwrap();
    assert_eq!(recovered["lapi"], true);
    assert!(
        recovered["decisions"].to_string().contains("198.51.100.77"),
        "restored persistent CrowdSec volumes must retain active decisions"
    );
    assert!(
        syscraft_agent::security::credentials::authenticate(&store, &server, &bouncer_key)
            .await
            .is_ok(),
        "restored persistent CrowdSec volumes must retain valid bouncer credentials"
    );
    cleanup(&store).await;
}
