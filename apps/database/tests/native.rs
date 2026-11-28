use syscraft_database::{
    DatabaseError,
    client::{Client, Target},
    credentials::Password,
    models::Engine,
};

#[tokio::test]
#[ignore = "run through ops/testing/database-native.ts against its disposable TLS fixtures"]
async fn native_protocol_authentication_and_verified_tls_for_both_engines() {
    assert_eq!(std::env::var("SYSCRAFT_NATIVE_DATABASE_TEST").unwrap(), "1");
    let directory =
        std::path::PathBuf::from(std::env::var("SYSCRAFT_NATIVE_DATABASE_DIRECTORY").unwrap());
    assert!(
        directory
            .to_string_lossy()
            .starts_with("/tmp/syscraft-native-db-")
    );
    let password = Password::new(
        std::fs::read_to_string(directory.join("monitor-password"))
            .unwrap()
            .trim()
            .into(),
    )
    .unwrap();
    for (engine, key) in [
        (Engine::Mariadb, "SYSCRAFT_NATIVE_MARIADB_PORT"),
        (Engine::Postgres, "SYSCRAFT_NATIVE_POSTGRES_PORT"),
    ] {
        let port = std::env::var(key).unwrap().parse::<u16>().unwrap();
        assert!(port > 1024);
        let target =
            Target::verified_tls("localhost".into(), port, directory.join("ca.crt")).unwrap();
        let mut client = Client::connect(engine, &target, "syscraft_monitor_probe", &password)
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
        let bootstrap =
            Password::new(std::fs::read_to_string(directory.join("admin-password")).unwrap())
                .unwrap();
        let provision_password = Password::generate().unwrap();
        let monitor_password = Password::generate().unwrap();
        Client::bootstrap(
            engine,
            &target,
            &bootstrap,
            "syscraft_provision_lifecycle",
            &provision_password,
            "syscraft_monitor_lifecycle",
            &monitor_password,
        )
        .await
        .unwrap();
        let mut probe = Client::connect(
            engine,
            &target,
            "syscraft_monitor_lifecycle",
            &monitor_password,
        )
        .await
        .unwrap();
        assert!(probe.health().await.unwrap().authenticated);
        let metrics = probe.metrics().await.unwrap();
        assert!(metrics.active_connections > 0);
        assert!(metrics.maximum_connections > 0);
        let public = serde_json::to_string(&metrics).unwrap();
        assert!(!public.contains(monitor_password.expose()));
        let mut provision = Client::connect(
            engine,
            &target,
            "syscraft_provision_lifecycle",
            &provision_password,
        )
        .await
        .unwrap();
        assert!(provision.health().await.unwrap().authenticated);
        if let Client::Postgres(c) = &mut provision {
            let superuser: bool =
                sqlx::query_scalar("SELECT rolsuper FROM pg_roles WHERE rolname=CURRENT_USER")
                    .fetch_one(&mut **c)
                    .await
                    .unwrap();
            assert!(!superuser);
        }
        exercise_provisioning(
            engine,
            &target,
            &mut provision,
            &provision_password,
            &directory,
        )
        .await;
        let wrong_password = Password::generate().unwrap();
        assert!(matches!(
            Client::connect(engine, &target, "syscraft_monitor_probe", &wrong_password).await,
            Err(DatabaseError::Authentication)
        ));
        let untrusted =
            Target::verified_tls("localhost".into(), port, directory.join("untrusted-ca.crt"))
                .unwrap();
        assert!(matches!(
            Client::connect(engine, &untrusted, "syscraft_monitor_probe", &password).await,
            Err(DatabaseError::Tls)
        ));
    }
}

async fn application(
    engine: Engine,
    port: u16,
    ca: &std::path::Path,
    user: &str,
    password: &Password,
    db: &str,
) -> Result<Client, sqlx::Error> {
    use sqlx::{ConnectOptions, Connection};
    match engine {
        Engine::Mariadb => Ok(Client::Mariadb(Box::new(
            sqlx::MySqlConnection::connect_with(
                &sqlx::mysql::MySqlConnectOptions::new()
                    .host("localhost")
                    .port(port)
                    .username(user)
                    .password(password.expose())
                    .database(db)
                    .ssl_mode(sqlx::mysql::MySqlSslMode::VerifyIdentity)
                    .ssl_ca(ca)
                    .disable_statement_logging(),
            )
            .await?,
        ))),
        Engine::Postgres => Ok(Client::Postgres(Box::new(
            sqlx::PgConnection::connect_with(
                &sqlx::postgres::PgConnectOptions::new_without_pgpass()
                    .host("localhost")
                    .port(port)
                    .username(user)
                    .password(password.expose())
                    .database(db)
                    .ssl_mode(sqlx::postgres::PgSslMode::VerifyFull)
                    .ssl_root_cert(ca)
                    .disable_statement_logging(),
            )
            .await?,
        ))),
    }
}
async fn statement(client: &mut Client, sql: &'static str) -> Result<(), sqlx::Error> {
    match client {
        Client::Mariadb(c) => {
            sqlx::query(sql).execute(&mut **c).await?;
        }
        Client::Postgres(c) => {
            sqlx::query(sql).execute(&mut **c).await?;
        }
    }
    Ok(())
}
async fn exercise_provisioning(
    engine: Engine,
    target: &Target,
    provision: &mut Client,
    admin: &Password,
    directory: &std::path::Path,
) {
    use syscraft_database::{
        models::{PermissionPreset, Permissions},
        validation::Identifier,
    };
    let owner = Identifier::new(engine, "app_owner_a").unwrap();
    let reader = Identifier::new(engine, "app_reader").unwrap();
    let db = Identifier::new(engine, "application_a").unwrap();
    let other = Identifier::new(engine, "application_b").unwrap();
    let owner_password = Password::generate().unwrap();
    let reader_password = Password::generate().unwrap();
    let host = if engine == Engine::Mariadb {
        Some("%")
    } else {
        None
    };
    provision
        .create_user(&owner, host, host.is_some(), &owner_password)
        .await
        .unwrap();
    provision
        .create_user(&reader, host, host.is_some(), &reader_password)
        .await
        .unwrap();
    assert!(provision.user_exists(&owner, host).await.unwrap());
    provision
        .create_database(
            &db,
            if engine == Engine::Postgres {
                Some(&owner)
            } else {
                None
            },
        )
        .await
        .unwrap();
    provision
        .create_database(
            &other,
            if engine == Engine::Postgres {
                Some(&reader)
            } else {
                None
            },
        )
        .await
        .unwrap();
    let wildcard = Identifier::new(engine, "applicationxa").unwrap();
    provision
        .create_database(
            &wildcard,
            if engine == Engine::Postgres {
                Some(&reader)
            } else {
                None
            },
        )
        .await
        .unwrap();
    let owner_policy = Permissions::preset(engine, PermissionPreset::ApplicationOwner);
    let reader_policy = Permissions::preset(engine, PermissionPreset::ReadOnly);
    if engine == Engine::Mariadb {
        provision
            .maria_permissions(&db, &owner, "%", true, &owner_policy)
            .await
            .unwrap();
        provision
            .maria_permissions(&db, &reader, "%", true, &reader_policy)
            .await
            .unwrap();
    } else {
        let mut session =
            Client::connect_database(engine, target, "syscraft_provision_lifecycle", admin, &db)
                .await
                .unwrap();
        session
            .postgres_permissions(&db, &owner, &owner, &owner_policy)
            .await
            .unwrap();
        session
            .postgres_permissions(&db, &owner, &reader, &reader_policy)
            .await
            .unwrap();
    }
    let key = if engine == Engine::Mariadb {
        "SYSCRAFT_NATIVE_MARIADB_PORT"
    } else {
        "SYSCRAFT_NATIVE_POSTGRES_PORT"
    };
    let port = std::env::var(key).unwrap().parse().unwrap();
    let ca = directory.join("ca.crt");
    let mut app = application(
        engine,
        port,
        &ca,
        owner.as_str(),
        &owner_password,
        db.as_str(),
    )
    .await
    .unwrap();
    statement(
        &mut app,
        "CREATE TABLE integrity_test (id INTEGER PRIMARY KEY, value VARCHAR(30))",
    )
    .await
    .unwrap();
    statement(&mut app, "INSERT INTO integrity_test VALUES (1,'survives')")
        .await
        .unwrap();
    assert!(
        application(
            engine,
            port,
            &ca,
            owner.as_str(),
            &owner_password,
            other.as_str()
        )
        .await
        .is_err()
    );
    assert!(
        application(
            engine,
            port,
            &ca,
            owner.as_str(),
            &owner_password,
            wildcard.as_str()
        )
        .await
        .is_err()
    );
    let mut read = application(
        engine,
        port,
        &ca,
        reader.as_str(),
        &reader_password,
        db.as_str(),
    )
    .await
    .unwrap();
    statement(&mut read, "SELECT * FROM integrity_test")
        .await
        .unwrap();
    assert!(
        statement(
            &mut read,
            "INSERT INTO integrity_test VALUES (2,'forbidden')"
        )
        .await
        .is_err()
    );
    statement(&mut app, "CREATE TABLE future_test (id INTEGER)")
        .await
        .unwrap();
    statement(&mut read, "SELECT * FROM future_test")
        .await
        .unwrap();
    let rotated = Password::generate().unwrap();
    provision
        .rotate_password(&reader, host, host.is_some(), &rotated)
        .await
        .unwrap();
    assert!(
        application(
            engine,
            port,
            &ca,
            reader.as_str(),
            &reader_password,
            db.as_str()
        )
        .await
        .is_err()
    );
    assert!(
        application(engine, port, &ca, reader.as_str(), &rotated, db.as_str())
            .await
            .is_ok()
    );
    drop(app);
    drop(read);
    if engine == Engine::Mariadb {
        let actual = provision
            .maria_effective_permissions(&db, &reader, "%")
            .await
            .unwrap();
        assert_eq!(actual, vec!["SELECT".to_string(), "SHOW VIEW".to_string()]);
        provision
            .maria_permissions(
                &db,
                &reader,
                "%",
                true,
                &Permissions::Mariadb { privileges: vec![] },
            )
            .await
            .unwrap();
        assert!(
            application(engine, port, &ca, reader.as_str(), &rotated, db.as_str())
                .await
                .is_err()
        );
    } else {
        let mut session =
            Client::connect_database(engine, target, "syscraft_provision_lifecycle", admin, &db)
                .await
                .unwrap();
        assert!(
            session
                .audit_postgres_permissions(&db, &owner, &reader, &reader_policy)
                .await
                .unwrap()
        );
    }
    provision.delete_database(&wildcard).await.unwrap();
    assert!(provision.database_information(&db).await.unwrap().bytes > 0);
    provision.delete_database(&db).await.unwrap();
    assert!(!provision.database_exists(&db).await.unwrap());
    assert!(provision.database_exists(&other).await.unwrap());
    provision.delete_database(&other).await.unwrap();
    provision
        .delete_user(&reader, host, host.is_some())
        .await
        .unwrap();
    provision
        .delete_user(&owner, host, host.is_some())
        .await
        .unwrap();
}
