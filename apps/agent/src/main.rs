use syscraft_agent::config::Config;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!(
            "syscraft-agent {} (protocol={} target={} sha={})",
            env!("CARGO_PKG_VERSION"),
            syscraft_agent::remote::PROTOCOL_VERSION,
            env!("SYSCRAFT_BUILD_TARGET"),
            env!("SYSCRAFT_GIT_SHA")
        );
        return Ok(());
    }
    if std::env::args().nth(1).as_deref() == Some("--host-package-job") {
        let mut args = std::env::args().skip(2);
        let id = args.next().ok_or("missing job id")?.parse()?;
        let action = args.next().ok_or("missing job action")?;
        let deadline = args.next().ok_or("missing job deadline")?.parse()?;
        let package = args.next();
        if args.next().is_some() {
            return Err("unexpected package job arguments".into());
        }
        return syscraft_agent::host_packages::execute(id, &action, deadline, package.as_deref())
            .await;
    }
    match dotenvy::from_filename(".env") {
        Ok(_) => {}
        Err(dotenvy::Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();
    let config = Config::from_env()?;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let parent = config.socket.parent().ok_or("missing socket directory")?;
    if !parent.exists() {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)?;
    }
    if std::fs::metadata(parent)?.permissions().mode() & 0o077 != 0 {
        return Err("agent socket directory must have mode 0700".into());
    }
    let state_path = std::env::var("SYSCRAFT_AGENT_STATE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("/var/lib/syscraft/agent/operations.json"));
    let remote_config = syscraft_agent::remote::RemoteConfig::from_env(&state_path)?;
    let store = syscraft_agent::operations::Store::open(
        config.token.clone(),
        config.identity.clone(),
        state_path.clone(),
    )
    .await
    .map_err(|error| {
        format!(
            "failed to open agent state store at {} ({error:?}); set SYSCRAFT_AGENT_STATE to a writable private path",
            state_path.display()
        )
    })?
    .with_previous_token(config.previous_token);
    // The persistent journal lock is held before inspecting/removing a stale socket.
    // A live listener, non-socket file, or differently owned socket is never removed.
    if config.socket.exists() {
        use std::os::unix::fs::{FileTypeExt, MetadataExt};
        let metadata = std::fs::symlink_metadata(&config.socket)?;
        if !metadata.file_type().is_socket() || metadata.uid() != std::fs::metadata(parent)?.uid() {
            return Err("refusing to replace agent socket".into());
        }
        match tokio::time::timeout(
            std::time::Duration::from_secs(1),
            tokio::net::UnixStream::connect(&config.socket),
        )
        .await
        {
            Ok(Err(error)) if error.kind() == std::io::ErrorKind::ConnectionRefused => {
                std::fs::remove_file(&config.socket)?
            }
            _ => return Err("agent socket is already active or cannot be verified".into()),
        }
    }
    let listener = tokio::net::UnixListener::bind(&config.socket)?;
    std::fs::set_permissions(&config.socket, std::fs::Permissions::from_mode(0o600))?;
    let security_maintenance = syscraft_agent::security::maintenance::spawn(store.clone());
    let shared_monitor = syscraft_agent::monitor::Monitor::start();
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let remote_task = remote_config.map(|remote| {
        tokio::spawn(syscraft_agent::remote::run_outbound_loop(
            remote,
            store.clone(),
            shared_monitor.clone(),
            shutdown_rx,
        ))
    });
    tracing::info!("agent listening on private Unix socket");
    axum::serve(
        listener,
        syscraft_agent::routes::router_with_store_and_monitor(
            config.token,
            config.identity,
            store.clone(),
            shared_monitor,
        ),
    )
    .with_graceful_shutdown(shutdown(shutdown_tx))
    .await?;
    if let Some(mut task) = remote_task
        && tokio::time::timeout(std::time::Duration::from_secs(5), &mut task)
            .await
            .is_err()
    {
        task.abort();
    }
    security_maintenance.abort();
    let _ = std::fs::remove_file(&config.socket);
    Ok(())
}

async fn shutdown(shutdown_tx: tokio::sync::watch::Sender<bool>) {
    let interrupt = async {
        tokio::signal::ctrl_c()
            .await
            .expect("install Ctrl+C handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! { () = interrupt => {}, () = terminate => {} }
    let _ = shutdown_tx.send(true);
    tracing::info!("agent shutting down");
}
