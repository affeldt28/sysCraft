//! Read-only security observation. Discovery never confers management ownership.
pub mod client;
pub mod credentials;
pub mod enforcement;
pub mod hardening;
pub mod health;
pub mod maintenance;
pub mod management;
pub mod models;
pub mod policy;
use crate::docker;
use bollard::query_parameters::ListContainersOptions;
use serde_json::{Value, json};

pub async fn observe() -> Value {
    let discovery = match docker::connect() {
        Ok(docker) => docker
            .list_containers(Some(ListContainersOptions {
                all: true,
                ..Default::default()
            }))
            .await
            .ok(),
        Err(_) => None,
    };
    let containers: Vec<Value> = discovery.as_ref().into_iter().flatten().filter_map(|item| {
        let image = item.image.as_deref()?;
        // An image match is a discovery hint, never evidence of version, health or ownership.
        let repository = image.split('@').next()?.rsplit('/').next()?.split(':').next()?;
        if repository != "crowdsec" { return None; }
        let id = item.id.as_deref()?;
        if id.len()!=64 || !id.bytes().all(|b|b.is_ascii_hexdigit()) {return None;}
        Some(json!({"id":id,"image":image.chars().take(300).collect::<String>(),
            "state":item.state.as_ref().map(|s|s.to_string()).unwrap_or_else(||"unknown".into()),"ownership":"external_read_only"}))
    }).take(100).collect();
    let (health, decisions) = client::observe_environment().await;
    json!({"discovery":if discovery.is_some(){"available"}else{"unavailable"},"containers":containers,
        "lapi":health,"engine":"unknown","acquisition":"unknown","enforcement":"unknown","appsec":"unknown","decisions":decisions})
}
