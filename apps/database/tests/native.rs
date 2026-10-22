use ferrix_database::{
    DatabaseError,
    client::{Client, Target},
    credentials::Password,
    models::Engine,
};

#[tokio::test]
#[ignore = "run through ops/testing/database-native.ts against its disposable TLS fixtures"]
async fn native_protocol_authentication_and_verified_tls_for_both_engines() {
    assert_eq!(std::env::var("FERRIX_NATIVE_DATABASE_TEST").unwrap(), "1");
    let directory =
        std::path::PathBuf::from(std::env::var("FERRIX_NATIVE_DATABASE_DIRECTORY").unwrap());
    assert!(
        directory
            .to_string_lossy()
            .starts_with("/tmp/ferrix-native-db-")
    );
    let password = Password::new(
        std::fs::read_to_string(directory.join("monitor-password"))
            .unwrap()
            .trim()
            .into(),
    )
    .unwrap();
    for (engine, key) in [
        (Engine::Mariadb, "FERRIX_NATIVE_MARIADB_PORT"),
        (Engine::Postgres, "FERRIX_NATIVE_POSTGRES_PORT"),
    ] {
        let port = std::env::var(key).unwrap().parse::<u16>().unwrap();
        assert!(port > 1024);
        let target =
            Target::verified_tls("localhost".into(), port, directory.join("ca.crt")).unwrap();
        let mut client = Client::connect(engine, &target, "ferrix_monitor_probe", &password)
            .await
            .unwrap();
        let health = client.health().await.unwrap();
        assert!(health.authenticated);
        assert_eq!(health.engine, engine);
        assert!(health.sampled_at_unix_seconds > 0);
        let public = serde_json::to_string(&health).unwrap();
        assert!(!public.contains(password.expose()));
        match &mut client {
            Client::Postgres(connection) => {
                let privileged:bool=sqlx::query_scalar("SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname=CURRENT_USER").fetch_one(&mut **connection).await.unwrap();
                assert!(!privileged);
                let denied = sqlx::query("SELECT rolname FROM pg_authid")
                    .fetch_all(&mut **connection)
                    .await
                    .err()
                    .unwrap();
                assert_eq!(DatabaseError::from(denied), DatabaseError::Permission);

                let encrypted: bool =
                    sqlx::query_scalar("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()")
                        .fetch_one(&mut **connection)
                        .await
                        .unwrap();
                assert!(encrypted);
            }
            Client::Mariadb(connection) => {
                let denied = sqlx::query("SELECT User FROM mysql.user")
                    .fetch_all(&mut **connection)
                    .await
                    .err()
                    .unwrap();
                assert_eq!(DatabaseError::from(denied), DatabaseError::Permission);
                let cipher: (String, String) =
                    sqlx::query_as("SHOW SESSION STATUS LIKE 'Ssl_cipher'")
                        .fetch_one(&mut **connection)
                        .await
                        .unwrap();
                assert!(!cipher.1.is_empty());
            }
        }
        let wrong_password = Password::generate().unwrap();
        assert!(matches!(
            Client::connect(engine, &target, "ferrix_monitor_probe", &wrong_password).await,
            Err(DatabaseError::Authentication)
        ));
        let untrusted =
            Target::verified_tls("localhost".into(), port, directory.join("untrusted-ca.crt"))
                .unwrap();
        assert!(matches!(
            Client::connect(engine, &untrusted, "ferrix_monitor_probe", &password).await,
            Err(DatabaseError::Tls)
        ));
    }
}
