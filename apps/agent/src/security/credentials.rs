//! Fixed-name bouncer rotation; secrets remain in encrypted control-plane payloads, never the journal.
use crate::{
    error::ApiError,
    hosting::{component, exec},
    mutations::{own, verify},
    operations::{Operation, Store},
};
use bollard::query_parameters::RestartContainerOptions;
use serde_json::Value;
use subtle::ConstantTimeEq;

pub async fn authenticate(store: &Store, server: &str, key: &str) -> Result<(), ApiError> {
    let docker = crate::docker::connect()?;
    let engine = own(store, &component(server, "security"), "container").await?;
    verify(&docker, &engine, store).await?;
    super::enforcement::private_upload(
        &docker,
        &engine.docker_id,
        "/run",
        "syscraft-lapi-check.key",
        key.as_bytes(),
    )
    .await?;
    exec(
        &docker,
        &engine.docker_id,
        vec![
            "/bin/busybox".into(),
            "sh".into(),
            "-c".into(),
            "key=$(/bin/busybox cat /run/syscraft-lapi-check.key) && /bin/busybox rm -f /run/syscraft-lapi-check.key && exec /bin/busybox wget -q -Y off -T 5 -O /dev/null --header \"X-Api-Key: $key\" http://127.0.0.1:8080/v1/decisions".into(),
        ],
        vec![],
        None,
    )
    .await?;
    Ok(())
}
async fn registered(store: &Store, server: &str) -> Result<bool, ApiError> {
    let text = super::management::cli(
        store,
        server,
        vec!["bouncers".into(), "list".into(), "-o".into(), "json".into()],
    )
    .await?;
    let value: Value = serde_json::from_str(&text).map_err(|_| ApiError::Internal)?;
    Ok(value
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item["name"] == "syscraft")))
}
pub async fn ensure_initial(store: &Store, server: &str, key: &str) -> Result<(), ApiError> {
    if !registered(store, server).await? {
        super::management::cli(
            store,
            server,
            vec![
                "bouncers".into(),
                "add".into(),
                "syscraft".into(),
                "--key".into(),
                key.into(),
            ],
        )
        .await?;
    }
    authenticate(store, server, key).await
}
async fn set_registration(store: &Store, server: &str, key: &str) -> Result<(), ApiError> {
    if registered(store, server).await? {
        super::management::cli(
            store,
            server,
            vec!["bouncers".into(), "delete".into(), "syscraft".into()],
        )
        .await?;
    }
    super::management::cli(
        store,
        server,
        vec![
            "bouncers".into(),
            "add".into(),
            "syscraft".into(),
            "--key".into(),
            key.into(),
        ],
    )
    .await?;
    Ok(())
}
async fn restart(store: &Store, server: &str, role: &str) -> Result<(), ApiError> {
    if !["security", "proxy"].contains(&role) {
        return Err(ApiError::Forbidden);
    }
    let docker = crate::docker::connect()?;
    let owned = own(store, &component(server, role), "container").await?;
    verify(&docker, &owned, store).await?;
    docker
        .restart_container(
            &owned.docker_id,
            Some(RestartContainerOptions {
                t: Some(30),
                ..Default::default()
            }),
        )
        .await
        .map_err(crate::docker::docker_error)?;
    if role == "security" {
        for _ in 0..30 {
            if super::management::cli(store, server, vec!["lapi".into(), "status".into()])
                .await
                .is_ok()
            {
                return Ok(());
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        return Err(ApiError::Conflict);
    }
    Ok(())
}
async fn key_file(store: &Store, server: &str, key: &str) -> Result<(), ApiError> {
    let docker = crate::docker::connect()?;
    let proxy = own(store, &component(server, "proxy"), "container").await?;
    verify(&docker, &proxy, store).await?;
    super::enforcement::private_upload(
        &docker,
        &proxy.docker_id,
        "/var/lib/traefik",
        "syscraft-bouncer.key",
        key.as_bytes(),
    )
    .await?;
    restart(store, server, "proxy").await
}
async fn last_pull(store: &Store, server: &str) -> Result<Option<String>, ApiError> {
    let text = super::management::cli(
        store,
        server,
        vec!["bouncers".into(), "list".into(), "-o".into(), "json".into()],
    )
    .await?;
    let rows: Value = serde_json::from_str(&text).map_err(|_| ApiError::Internal)?;
    Ok(pull_from_rows(&rows))
}
fn pull_from_rows(rows: &Value) -> Option<String> {
    rows.as_array()?
        .iter()
        .filter(|row| {
            let owned = row["name"].as_str().is_some_and(|name| {
                name == "syscraft" || (name.starts_with("syscraft@") && row["auto_created"] == true)
            });
            owned
                && row["type"] == "Crowdsec-Bouncer-Traefik-Plugin"
                && row["version"] == super::policy::PLUGIN_VERSION
                && row["revoked"] == false
        })
        .filter_map(|row| row["last_pull"].as_str())
        .filter(|time| {
            !time.is_empty() && !time.starts_with("0001-") && !time.starts_with("1970-01-01")
        })
        .max()
        .map(str::to_owned)
}

async fn wait_pull(store: &Store, server: &str, before: Option<String>) -> Result<(), ApiError> {
    let docker = crate::docker::connect()?;
    let proxy = own(store, &component(server, "proxy"), "container").await?;
    for _ in 0..30 {
        let pull = last_pull(store, server).await?;
        if pull.is_some()
            && pull != before
            && crate::proxy::api(&docker, &proxy, "/api/rawdata")
                .await
                .is_ok_and(|raw| {
                    raw["middlewares"]["syscraft-security@file"]["status"] == "enabled"
                })
        {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    Err(ApiError::Conflict)
}
pub async fn recover(store: &Store, server: &str, key: &str) -> Result<(), ApiError> {
    restart(store, server, "security").await?;
    set_registration(store, server, key).await?;
    restart(store, server, "security").await?;
    authenticate(store, server, key).await?;
    let before = last_pull(store, server).await?;
    key_file(store, server, key).await?;
    wait_pull(store, server, before).await?;
    let mut journal = store.journal.lock().await;
    journal.security_key_rotation.remove(server);
    store.save(&journal).await
}
pub async fn rotate(
    store: &Store,
    op: &Operation,
    old: &str,
    new: &str,
    revision: u32,
) -> Result<(), ApiError> {
    let server = &op.project_id;
    crate::backup::coordinator::stage(store, op, "rotation_preflight", 10).await?;
    {
        let journal = store.journal.lock().await;
        if journal.security_key_rotation.contains_key(server)
            || journal
                .security_configuration
                .get(server)
                .is_none_or(|configuration| configuration.revision != revision)
        {
            return Err(ApiError::Conflict);
        }
    }
    let docker = crate::docker::connect()?;
    let proxy = own(store, &component(server, "proxy"), "container").await?;
    verify(&docker, &proxy, store).await?;
    let actual = exec(
        &docker,
        &proxy.docker_id,
        vec![
            "/bin/cat".into(),
            "/var/lib/traefik/syscraft-bouncer.key".into(),
        ],
        vec![],
        None,
    )
    .await?;
    if !bool::from(actual.trim().as_bytes().ct_eq(old.as_bytes())) {
        return Err(ApiError::Conflict);
    }
    authenticate(store, server, old).await?;
    {
        let mut journal = store.journal.lock().await;
        journal
            .security_key_rotation
            .insert(server.clone(), op.id.clone());
        store.save(&journal).await?;
    }
    let applied = async {
        set_registration(store, server, new).await?;
        crate::backup::coordinator::stage(store, op, "bouncer_key_registered", 30).await?;
        restart(store, server, "security").await?;
        crate::backup::coordinator::stage(store, op, "lapi_restarted", 45).await?;
        authenticate(store, server, new).await?;
        if authenticate(store, server, old).await.is_ok() {
            return Err(ApiError::Conflict);
        }
        crate::backup::coordinator::stage(store, op, "credential_authentication_verified", 60)
            .await?;
        let before = last_pull(store, server).await?;
        key_file(store, server, new).await?;
        crate::backup::coordinator::stage(store, op, "traefik_restarted", 75).await?;
        wait_pull(store, server, before).await?;
        crate::backup::coordinator::stage(store, op, "bouncer_pull_verified", 90).await
    }
    .await;
    if let Err(error) = applied {
        recover(store, server, old)
            .await
            .map_err(|_| ApiError::Internal)?;
        return Err(error);
    }
    // The submission coordinator clears the recovery intent atomically with its Succeeded
    // receipt. A crash before that commit can still restore the control plane's previous key.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_native_active_traefik_pull_records_verify_rotation() {
        let rows = json!([
            {"name":"syscraft","type":"Wget","version":"N/A","last_pull":"2026-11-01T12:02:00Z","revoked":false},
            {"name":"external","type":"Crowdsec-Bouncer-Traefik-Plugin","version":"v1.7.1","last_pull":"2026-11-01T12:03:00Z","revoked":false},
            {"name":"syscraft@external","auto_created":false,"type":"Crowdsec-Bouncer-Traefik-Plugin","version":"v1.7.1","last_pull":"2026-11-01T12:04:00Z","revoked":false},
            {"name":"syscraft@172.19.0.3","auto_created":true,"type":"Crowdsec-Bouncer-Traefik-Plugin","version":"v1.7.1","last_pull":"2026-11-01T12:01:00Z","revoked":false}
        ]);
        assert_eq!(
            pull_from_rows(&rows).as_deref(),
            Some("2026-11-01T12:01:00Z")
        );
        assert!(
            pull_from_rows(
                &json!([{"name":"syscraft","type":"Wget","last_api_pull":"2026-11-01T12:00:00Z"}])
            )
            .is_none()
        );
    }
}
