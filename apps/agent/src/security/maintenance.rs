//! Bounded log maintenance is local to the agent and independent of dashboard availability.
use crate::{
    error::ApiError,
    hosting::{component, exec},
    mutations::{own, verify},
    operations::Store,
};
use bollard::query_parameters::KillContainerOptions;
const LOG: &str = "/var/log/syscraft/access.json";
const PREVIOUS: &str = "/var/log/syscraft/access.previous.json";
const THRESHOLD: u64 = 64 * 1024 * 1024;

pub async fn rotate(store: &Store, server: &str) -> Result<(), ApiError> {
    let docker = crate::docker::connect()?;
    let proxy = own(store, &component(server, "proxy"), "container").await?;
    let actual = verify(&docker, &proxy, store).await?;
    if actual["State"]["Running"] != true {
        return Err(ApiError::Conflict);
    }
    let Some(arguments) = actual["Config"]["Cmd"].as_array() else {
        return Err(ApiError::Conflict);
    };
    if !arguments
        .iter()
        .any(|arg| arg == "--accesslog.filepath=/var/log/syscraft/access.json")
    {
        return Err(ApiError::Conflict);
    }
    let stat = exec(
        &docker,
        &proxy.docker_id,
        vec![
            "/bin/busybox".into(),
            "stat".into(),
            "-c".into(),
            "%F:%s".into(),
            "--".into(),
            LOG.into(),
        ],
        vec![],
        None,
    )
    .await;
    let rotate = match stat {
        Ok(stat) => {
            let size = stat
                .trim()
                .strip_prefix("regular file:")
                .and_then(|size| size.parse::<u64>().ok())
                .ok_or(ApiError::Conflict)?;
            if size <= THRESHOLD {
                return Ok(());
            }
            true
        }
        Err(_) => {
            // A prior rename may have succeeded while reopen failed. Retry the supported signal.
            exec(
                &docker,
                &proxy.docker_id,
                vec![
                    "/bin/busybox".into(),
                    "stat".into(),
                    "--".into(),
                    PREVIOUS.into(),
                ],
                vec![],
                None,
            )
            .await?;
            false
        }
    };
    if rotate {
        exec(
            &docker,
            &proxy.docker_id,
            vec![
                "/bin/busybox".into(),
                "mv".into(),
                "-f".into(),
                "--".into(),
                LOG.into(),
                PREVIOUS.into(),
            ],
            vec![],
            None,
        )
        .await?;
    }
    docker
        .kill_container(
            &proxy.docker_id,
            Some(KillContainerOptions {
                signal: "USR1".into(),
            }),
        )
        .await
        .map_err(crate::docker::docker_error)
}
pub fn spawn(store: Store) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let servers = {
                let journal = store.journal.lock().await;
                journal
                    .security_configuration
                    .keys()
                    .cloned()
                    .collect::<Vec<_>>()
            };
            for server in servers {
                if !matches!(
                    tokio::time::timeout(
                        std::time::Duration::from_secs(10),
                        rotate(&store, &server)
                    )
                    .await,
                    Ok(Ok(()))
                ) {
                    tracing::warn!(
                        server_id = server,
                        "managed security access-log rotation needs attention"
                    );
                }
            }
        }
    })
}
