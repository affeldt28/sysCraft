use serde_json::{Value, json};
#[cfg(target_os = "linux")]
pub async fn list() -> Value {
    let Ok(connection) = zbus::Connection::system().await else {
        return json!({"status":"unavailable","services":[]});
    };
    let Ok(manager) = zbus::Proxy::new(
        &connection,
        "org.freedesktop.systemd1",
        "/org/freedesktop/systemd1",
        "org.freedesktop.systemd1.Manager",
    )
    .await
    else {
        return json!({"status":"unavailable","services":[]});
    };
    let mut services = Vec::new();
    for name in [
        "docker.service",
        "nginx.service",
        "postgresql.service",
        "mariadb.service",
        "crowdsec.service",
    ] {
        let path: Result<zbus::zvariant::OwnedObjectPath, _> =
            manager.call("GetUnit", &(name,)).await;
        if let Ok(path) = path {
            if let Ok(unit) = zbus::Proxy::new(
                &connection,
                "org.freedesktop.systemd1",
                path.as_str(),
                "org.freedesktop.systemd1.Unit",
            )
            .await
            {
                let active: Option<String> = unit.get_property("ActiveState").await.ok();
                let sub: Option<String> = unit.get_property("SubState").await.ok();
                services.push(json!({"name":name,"active_state":active,"sub_state":sub}));
            }
        }
    }
    json!({"status":"available","services":services})
}
#[cfg(not(target_os = "linux"))]
pub async fn list() -> Value {
    json!({"status":"unsupported","services":[]})
}
