//! Read-only comparison of journal intent, owned files and Traefik's loaded configuration.
//! Configuration presence is deliberately distinct from processing and enforced request counts.
use crate::{
    hosting::{component, exec},
    mutations::{own, verify},
    operations::Store,
};
use serde_json::{Value, json};

pub async fn observe(store: &Store, server: &str) -> Value {
    let (configuration, sites) = {
        let journal = store.journal.lock().await;
        (
            journal.security_configuration.get(server).cloned(),
            journal
                .websites
                .iter()
                .filter(|(_, site)| site.server_id == server && !site.deleted)
                .take(1000)
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>(),
        )
    };
    let Some(configuration) = configuration else {
        return json!({"middleware":"not_configured","configuration":"not_configured","acquisition":"not_configured","processing":"unknown","appsec":"disabled","routes":[]});
    };
    let Ok(docker) = crate::docker::connect() else {
        return json!({"middleware":"unavailable","configuration":"unknown","acquisition":"unknown","processing":"unknown","appsec":"unknown","routes":[]});
    };
    let proxy = own(store, &component(server, "proxy"), "container")
        .await
        .ok();
    let mut raw = None;
    let mut matches = false;
    if let Some(proxy) = proxy
        && verify(&docker, &proxy, store).await.is_ok()
    {
        raw = crate::proxy::api(&docker, &proxy, "/api/rawdata")
            .await
            .ok();
        if let Ok(file) = exec(
            &docker,
            &proxy.docker_id,
            vec![
                "/bin/cat".into(),
                "/etc/traefik/dynamic/syscraft-security.yaml".into(),
            ],
            vec![],
            None,
        )
        .await
        {
            matches = serde_json::from_str::<Value>(&file).ok()
                == configuration.policy.middleware(server).ok();
        }
    }
    let middleware = match &raw {
        None => "unavailable",
        Some(raw) if raw["middlewares"]["syscraft-security@file"]["status"] == "enabled" => {
            "loaded"
        }
        Some(_) => "missing_or_invalid",
    };
    let mut acquisition = "unavailable";
    let mut appsec = if configuration.policy.appsec == "disabled" {
        "disabled"
    } else {
        "unavailable"
    };
    if let Ok(engine) = own(store, &component(server, "security"), "container").await
        && verify(&docker, &engine, store).await.is_ok()
    {
        if let Ok(file) = exec(
            &docker,
            &engine.docker_id,
            vec![
                "/bin/cat".into(),
                "/etc/crowdsec/acquis.d/syscraft-traefik.yaml".into(),
            ],
            vec![],
            None,
        )
        .await
        {
            let expected = json!({"source":"file","filenames":["/var/log/syscraft/*.json"],"labels":{"type":"traefik"}});
            acquisition = if serde_json::from_str::<Value>(&file).ok().as_ref() == Some(&expected) {
                "configured"
            } else {
                "drift"
            };
        }
        if configuration.policy.appsec != "disabled" {
            let source = exec(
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
            .ok();
            let listeners = exec(
                &docker,
                &engine.docker_id,
                vec!["/bin/busybox".into(), "netstat".into(), "-lnt".into()],
                vec![],
                None,
            )
            .await
            .ok();
            appsec = appsec_status(source.as_deref(), listeners.as_deref());
        }
    }
    let metrics = super::management::cli(
        store,
        server,
        vec![
            "metrics".into(),
            "show".into(),
            "acquisition".into(),
            "parsers".into(),
            "appsec".into(),
            "-o".into(),
            "json".into(),
        ],
    )
    .await
    .ok()
    .and_then(|text| serde_json::from_str::<Value>(&text).ok())
    .map(|value| metrics_projection(&value));
    let routes = sites.into_iter().map(|id| {
        let desired = configuration.policy.remediation && !configuration.exclusions.contains(&id)
            && (configuration.protect_all || configuration.protected_sites.contains(&id));
        let router = raw.as_ref().map(|raw| &raw["routers"][format!("site-{id}@file")]);
        let attached = router.is_some_and(|router| router["status"] == "enabled" && router["middlewares"].as_array().is_some_and(|items| items.iter().any(|item| item == "syscraft-security@file")));
        json!({"website_id":id,"desired":desired,"state":if raw.is_none(){"unknown"}else if desired != attached{"drift"}else if attached{"attached"}else{"excluded"}})
    }).collect::<Vec<_>>();
    json!({"middleware":middleware,"configuration":if matches{"matches"}else{"drift"},"acquisition":acquisition,"metrics":metrics,"processing":if metrics.as_ref().is_some_and(|value| value["lines_parsed"].as_u64().is_some_and(|count| count > 0)){"observed"}else{"unknown"},"appsec":appsec,"routes":routes})
}

// A local listener is not proof that Traefik can inspect requests end to end.
fn appsec_status(source: Option<&str>, listeners: Option<&str>) -> &'static str {
    let expected = json!({"source":"appsec","listen_addr":"0.0.0.0:7422","appsec_configs":["crowdsecurity/appsec-default"],"labels":{"type":"appsec"}});
    if source.is_none() {
        return "unavailable";
    }
    if source
        .and_then(|source| serde_json::from_str::<Value>(source).ok())
        .as_ref()
        != Some(&expected)
    {
        return "configuration_drift";
    }
    let Some(listeners) = listeners else {
        return "unknown";
    };
    if listeners.lines().any(|line| {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        fields.len() >= 6
            && matches!(fields[0], "tcp" | "tcp6")
            && matches!(fields[3], "0.0.0.0:7422" | ":::7422" | "[::]:7422")
            && fields[5] == "LISTEN"
    }) {
        "listening"
    } else {
        "not_listening"
    }
}

fn metrics_projection(value: &Value) -> Value {
    let number = |value: &Value| value.as_u64().filter(|n| *n <= 9_007_199_254_740_991);
    let acquisition = &value["acquisition"]["file:/var/log/syscraft/access.json"];
    let appsec = &value["appsec-engine"]["0.0.0.0:7422/"];
    json!({"lines_read":number(&acquisition["reads"]),"lines_parsed":number(&acquisition["parsed"]),
        "appsec_processed":number(&appsec["processed"]),"appsec_blocked":number(&appsec["blocked"]),
        "client_ip_normalized":number(&value["parsers"]["syscraft/trusted-client-ip"]["parsed"])})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn appsec_checks_configuration_and_exact_listener_without_claiming_enforcement() {
        let source = json!({"source":"appsec","listen_addr":"0.0.0.0:7422","appsec_configs":["crowdsecurity/appsec-default"],"labels":{"type":"appsec"}}).to_string();
        assert_eq!(appsec_status(None, None), "unavailable");
        assert_eq!(appsec_status(Some("{}"), None), "configuration_drift");
        assert_eq!(appsec_status(Some(&source), None), "unknown");
        assert_eq!(
            appsec_status(Some(&source), Some("tcp 0 0 0.0.0.0:7422 0.0.0.0:* LISTEN")),
            "listening"
        );
        for output in [
            "tcp 0 0 :::7422 :::* LISTEN",
            "tcp6 0 0 [::]:7422 [::]:* LISTEN",
        ] {
            assert_eq!(appsec_status(Some(&source), Some(output)), "listening");
        }
        for output in [
            "",
            "tcp 0 0 127.0.0.1:7422 0.0.0.0:* LISTEN",
            "tcp6 0 0 ::1:7422 :::* LISTEN",
            "tcp 0 0 0.0.0.0:17422 0.0.0.0:* LISTEN",
            "udp 0 0 0.0.0.0:7422 0.0.0.0:* LISTEN",
        ] {
            assert_eq!(appsec_status(Some(&source), Some(output)), "not_listening");
        }
    }
    #[test]
    fn native_counters_remain_distinct_and_missing_metrics_remain_unknown() {
        let sample = json!({"acquisition":{"file:/var/log/syscraft/access.json":{"reads":12,"parsed":10}},"appsec-engine":{"0.0.0.0:7422/":{"processed":8,"blocked":1}},"secret":"never-return"});
        let projected = metrics_projection(&sample);
        assert_eq!(projected["lines_parsed"], 10);
        assert_eq!(projected["appsec_processed"], 8);
        assert_eq!(projected["appsec_blocked"], 1);
        assert!(projected["client_ip_normalized"].is_null());
        assert!(!projected.to_string().contains("secret"));
        assert!(metrics_projection(&json!({}))["appsec_blocked"].is_null());
    }
}
