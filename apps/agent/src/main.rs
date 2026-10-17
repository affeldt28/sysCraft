use ferrix_agent::{config::Config, routes::router_with_identity};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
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
    // Never remove a pre-existing socket: it may belong to a running agent.
    let listener = tokio::net::UnixListener::bind(&config.socket)?;
    std::fs::set_permissions(&config.socket, std::fs::Permissions::from_mode(0o600))?;
    tracing::info!("agent listening on private Unix socket");
    axum::serve(
        listener,
        router_with_identity(config.token, config.identity),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    std::fs::remove_file(&config.socket)?;
    Ok(())
}

async fn shutdown() {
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
    tracing::info!("agent shutting down");
}
