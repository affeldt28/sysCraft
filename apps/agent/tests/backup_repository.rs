//! Run with an official Restic executable and an entirely fresh temporary directory.
use syscraft_agent::backup::{
    models::{Destination, Limits, Repository, Retention, Secret},
    repository::{Session, private_directory, private_file},
};
#[tokio::test]
#[ignore = "requires SYSCRAFT_RESTIC_BIN pointing to an installed official restic executable"]
async fn encrypted_repository_snapshots_checks_restore_and_policy_isolation() {
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("syscraft-backup-test-{}", uuid::Uuid::new_v4()));
    let repository = Repository {
        id: uuid::Uuid::new_v4().to_string(),
        destination: Destination::Local,
        password: Secret("b".repeat(64)),
        access_key: None,
        secret_key: None,
    };
    let resource = uuid::Uuid::new_v4().to_string();
    let policy = uuid::Uuid::new_v4().to_string();
    let snapshot;
    {
        let session = Session::open(
            &root,
            "isolated-test",
            repository.clone(),
            Limits::default(),
            true,
        )
        .unwrap();
        let initialized = session.initialize().await.unwrap();
        assert_eq!(initialized["format"], 2);
        let payload = session.workspace.join("payload");
        private_directory(&payload).unwrap();
        private_file(&payload.join("manifest.json"), b"{\"format\":1}").unwrap();
        private_file(
            &payload.join("application.txt"),
            b"private application content",
        )
        .unwrap();
        snapshot = session
            .backup(
                &payload,
                &resource,
                &policy,
                &uuid::Uuid::new_v4().to_string(),
            )
            .await
            .unwrap();
        assert_eq!(session.snapshots().await.unwrap().len(), 1);
        assert!(
            session
                .restore(&snapshot.id, &resource, &uuid::Uuid::new_v4().to_string())
                .await
                .is_err()
        );
        let target = session
            .restore(&snapshot.id, &resource, &policy)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read(target.join("application.txt")).unwrap(),
            b"private application content"
        );
        assert_eq!(
            session.check(true).await.unwrap()["verification"],
            "repository_checked"
        );
        let retention = Retention {
            last: 1,
            ..Retention::default()
        };
        assert!(
            session
                .retention_preview(&resource, &policy, &retention)
                .await
                .unwrap()
                .is_array()
        );
        let other_resource = uuid::Uuid::new_v4().to_string();
        let foreign = session
            .backup(
                &payload,
                &other_resource,
                &policy,
                &uuid::Uuid::new_v4().to_string(),
            )
            .await
            .unwrap();
        let latest = session
            .backup(
                &payload,
                &resource,
                &policy,
                &uuid::Uuid::new_v4().to_string(),
            )
            .await
            .unwrap();
        let eligible = session
            .retention_candidates(&resource, &policy, &retention)
            .await
            .unwrap();
        assert_eq!(eligible, vec![snapshot.id.clone()]);
        assert!(
            session
                .apply_retention(
                    &resource,
                    &policy,
                    &retention,
                    std::slice::from_ref(&foreign.id)
                )
                .await
                .is_err()
        );
        assert_eq!(
            session
                .apply_retention(&resource, &policy, &retention, &eligible)
                .await
                .unwrap(),
            eligible
        );
        session.prune().await.unwrap();
        let kept = session.snapshots().await.unwrap();
        assert_eq!(kept.len(), 2);
        assert!(kept.iter().any(|item| item.id == foreign.id));
        assert!(kept.iter().any(|item| item.id == latest.id));
        assert!(
            Session::open(
                &root,
                "isolated-test",
                repository.clone(),
                Limits::default(),
                false
            )
            .is_err()
        );
    }
    let workspace = root.join("workspaces");
    assert_eq!(std::fs::read_dir(workspace).unwrap().count(), 0);
    let session = Session::open(
        &root,
        "isolated-test",
        repository.clone(),
        Limits::default(),
        false,
    )
    .unwrap();
    assert_eq!(session.snapshots().await.unwrap().len(), 2);
    let retained = session
        .snapshots()
        .await
        .unwrap()
        .into_iter()
        .find(|item| item.tags.contains(&format!("syscraft-resource:{resource}")))
        .unwrap();
    let target = session
        .restore(&retained.id, &resource, &policy)
        .await
        .unwrap();
    assert_eq!(
        std::fs::read(target.join("application.txt")).unwrap(),
        b"private application content"
    );

    drop(session);
    let mut wrong = repository;
    wrong.password = Secret("c".repeat(64));
    assert!(Session::open(&root, "isolated-test", wrong, Limits::default(), false).is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
#[ignore = "requires the isolated HTTPS MinIO runner"]
async fn https_s3_repository_encrypts_and_restores_with_verified_tls() {
    assert_eq!(
        std::env::var("SYSCRAFT_BACKUP_S3_TEST").unwrap(),
        "disposable-https-minio"
    );
    let endpoint = std::env::var("SYSCRAFT_BACKUP_S3_ENDPOINT").unwrap();
    assert!(endpoint.starts_with("https://127.0.0.1:"));
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("syscraft-s3-backup-test-{}", uuid::Uuid::new_v4()));
    let repository = Repository {
        id: uuid::Uuid::new_v4().to_string(),
        destination: Destination::S3 {
            endpoint,
            bucket: format!("syscraft-test-{}", uuid::Uuid::new_v4().simple()),
            region: "us-east-1".into(),
        },
        password: Secret("r".repeat(64)),
        access_key: Some(Secret(std::env::var("SYSCRAFT_BACKUP_S3_ACCESS").unwrap())),
        secret_key: Some(Secret(std::env::var("SYSCRAFT_BACKUP_S3_SECRET").unwrap())),
    };
    {
        let session = Session::open(
            &root,
            "isolated-s3-test",
            repository,
            Limits::default(),
            true,
        )
        .unwrap();
        assert_eq!(session.initialize().await.unwrap()["remote"], true);
        let payload = session.workspace.join("payload");
        private_directory(&payload).unwrap();
        private_file(&payload.join("proof.txt"), b"encrypted S3 round trip").unwrap();
        let resource = uuid::Uuid::new_v4().to_string();
        let policy = uuid::Uuid::new_v4().to_string();
        let snapshot = session
            .backup(
                &payload,
                &resource,
                &policy,
                &uuid::Uuid::new_v4().to_string(),
            )
            .await
            .unwrap();
        let restored = session
            .restore(&snapshot.id, &resource, &policy)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read(restored.join("proof.txt")).unwrap(),
            b"encrypted S3 round trip"
        );
        session.check(true).await.unwrap();
    }
    std::fs::remove_dir_all(root).unwrap();
}
