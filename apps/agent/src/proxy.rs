//! SysCraft-owned Traefik. Management is reachable only inside its container namespace.
use crate::{
    docker::connect,
    error::ApiError,
    hosting::{child, component, config, exec, label_name, resource, start, upload},
    mutations::{execute_internal, own, verify},
    operations::*,
};
use bollard::Docker;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub const IMAGE: &str = "traefik:v3.7.15";
const DIRECTORY: &str = "/etc/traefik/dynamic";

const ACME_PREFIX: &str = "--certificatesresolvers.syscraft.acme";
const ACME_PRODUCTION: &str = "https://acme-v02.api.letsencrypt.org/directory";
const ACME_STAGING: &str = "https://acme-staging-v02.api.letsencrypt.org/directory";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AcmeEnvironment {
    Staging,
    Production,
}
impl AcmeEnvironment {
    fn directory(&self) -> &'static str {
        match self {
            Self::Staging => ACME_STAGING,
            Self::Production => ACME_PRODUCTION,
        }
    }
    fn storage(&self) -> &'static str {
        match self {
            Self::Staging => "/var/lib/traefik/acme-staging.json",
            Self::Production => "/var/lib/traefik/acme.json",
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcmeSettings {
    pub email: String,
    pub environment: AcmeEnvironment,
}
impl AcmeSettings {
    fn valid_email(&self) -> bool {
        let Some((local, domain)) = self.email.split_once('@') else {
            return false;
        };
        self.email.len() <= 254
            && !local.is_empty()
            && local.len() <= 64
            && local
                .bytes()
                .all(|value| value.is_ascii_alphanumeric() || b".+_%-".contains(&value))
            && hostname(&domain.to_ascii_lowercase())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub http_port: u16,
    pub https_port: u16,
    pub access_logs: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acme: Option<AcmeSettings>,
}
impl Settings {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.http_port == 0
            || self.https_port == 0
            || self.http_port == self.https_port
            || self.acme.as_ref().is_some_and(|acme| {
                self.http_port != 80 || self.https_port != 443 || !acme.valid_email()
            })
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
    pub fn arguments(&self) -> Vec<String> {
        let mut args = vec![
            "--entrypoints.web.address=:8080".into(),
            "--entrypoints.websecure.address=:8443".into(),
            "--entrypoints.traefik.address=127.0.0.1:9000".into(),
            "--providers.file.directory=/etc/traefik/dynamic".into(),
            "--providers.file.watch=true".into(),
            "--api.insecure=true".into(),
            "--api.dashboard=false".into(),
            "--log.format=json".into(),
        ];
        if let Some(acme) = &self.acme {
            args.extend([
                format!("{ACME_PREFIX}.email={}", acme.email),
                format!("{ACME_PREFIX}.caserver={}", acme.environment.directory()),
                format!("{ACME_PREFIX}.storage={}", acme.environment.storage()),
                format!("{ACME_PREFIX}.httpchallenge.entrypoint=web"),
            ]);
        }
        if self.access_logs {
            args.extend(["--accesslog=true".into(), "--accesslog.format=json".into()]);
        }
        args
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProxySpec {
    pub server_id: String,
    pub command: String,
    pub settings: Option<Settings>,
}
impl ProxySpec {
    pub fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        if uuid::Uuid::parse_str(&self.server_id).is_err()
            || op.project_id != self.server_id
            || op.resource_id != component(&self.server_id, "proxy")
            || !["install", "migrate", "start", "stop", "restart"].contains(&self.command.as_str())
            || ["install", "migrate"].contains(&self.command.as_str()) != self.settings.is_some()
        {
            return Err(ApiError::Validation);
        }
        if let Some(settings) = &self.settings {
            settings.validate()?;
        }
        Ok(())
    }
}

/// Only canonical ASCII DNS names reach Traefik expressions. IDNA conversion belongs at admission.
pub fn hostname(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

pub(crate) fn eligible_acme_hostname(value: &str) -> bool {
    let suffix = value.rsplit('.').next().unwrap_or_default();
    hostname(value)
        && suffix
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_lowercase)
        && ![
            "localhost",
            "local",
            "test",
            "invalid",
            "example",
            "onion",
            "internal",
        ]
        .contains(&suffix)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct WebsiteRouteProtection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub basic_auth_entry: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_cidrs: Vec<String>,
    #[serde(default)]
    pub block_indexing: bool,
}

impl WebsiteRouteProtection {
    pub fn is_empty(&self) -> bool {
        self.basic_auth_entry.is_none() && self.allowed_cidrs.is_empty() && !self.block_indexing
    }

    pub fn validate(&self) -> Result<(), ApiError> {
        if let Some(entry) = &self.basic_auth_entry {
            if entry.is_empty()
                || entry.len() > 256
                || entry
                    .bytes()
                    .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
            {
                return Err(ApiError::Validation);
            }
            let Some((user, hash)) = entry.split_once(':') else {
                return Err(ApiError::Validation);
            };
            if user.len() < 3
                || user.len() > 48
                || !user
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            {
                return Err(ApiError::Validation);
            }
            let valid_prefix = hash.starts_with("{SHA}")
                || hash.starts_with("$2y$")
                || hash.starts_with("$2a$")
                || hash.starts_with("$2b$")
                || hash.starts_with("$apr1$");
            if !valid_prefix || hash.len() < 12 || hash.contains(':') {
                return Err(ApiError::Validation);
            }
        }
        if self.allowed_cidrs.len() > 32 {
            return Err(ApiError::Validation);
        }
        for cidr in &self.allowed_cidrs {
            if !valid_ip_or_cidr(cidr) {
                return Err(ApiError::Validation);
            }
        }
        Ok(())
    }
}

fn valid_ip_or_cidr(value: &str) -> bool {
    if value.is_empty() || value.len() > 64 || value.bytes().any(|b| !b.is_ascii_graphic()) {
        return false;
    }
    if let Some((ip_part, prefix_part)) = value.split_once('/') {
        let Ok(ip) = ip_part.parse::<std::net::IpAddr>() else {
            return false;
        };
        let Ok(prefix) = prefix_part.parse::<u8>() else {
            return false;
        };
        match ip {
            std::net::IpAddr::V4(_) => prefix <= 32,
            std::net::IpAddr::V6(_) => prefix <= 128,
        }
    } else {
        value.parse::<std::net::IpAddr>().is_ok()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Router {
    rule: String,
    entry_points: Vec<String>,
    service: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    tls: Option<RouterTls>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    middlewares: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RouterTls {
    cert_resolver: &'static str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Service {
    load_balancer: LoadBalancer,
}
#[derive(Serialize)]
struct LoadBalancer {
    servers: Vec<Backend>,
}
#[derive(Serialize)]
struct Backend {
    url: String,
}
#[derive(Serialize)]
struct Http {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    middlewares: BTreeMap<String, RouteMiddleware>,
    routers: BTreeMap<String, Router>,
    services: BTreeMap<String, Service>,
}
#[derive(Serialize)]
#[serde(untagged)]
enum RouteMiddleware {
    Redirect(RedirectMiddleware),
    BasicAuth(BasicAuthMiddleware),
    IpAllowList(IpAllowListMiddleware),
    Headers(HeadersMiddleware),
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RedirectMiddleware {
    redirect_regex: RedirectRegex,
}
#[derive(Serialize)]
struct RedirectRegex {
    regex: &'static str,
    replacement: String,
    permanent: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BasicAuthMiddleware {
    basic_auth: BasicAuthSpec,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BasicAuthSpec {
    users: Vec<String>,
    remove_header: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IpAllowListMiddleware {
    ip_allow_list: IpAllowListSpec,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IpAllowListSpec {
    source_range: Vec<String>,
}
#[derive(Serialize)]
struct HeadersMiddleware {
    headers: HeadersSpec,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeadersSpec {
    custom_response_headers: BTreeMap<String, String>,
}
#[derive(Serialize)]
pub struct Dynamic {
    http: Http,
}
impl Dynamic {
    pub fn website(id: &str, hosts: &[String]) -> Result<Self, ApiError> {
        Self::website_url(
            id,
            &format!("http://{}:80", label_name(id, "wordpress")),
            hosts,
        )
    }

    pub fn website_target(id: &str, target_url: &str, hosts: &[String]) -> Result<Self, ApiError> {
        let parsed = url::Url::parse(target_url).map_err(|_| ApiError::Validation)?;
        if parsed.scheme() != "http"
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(ApiError::Validation);
        }
        Self::website_url(id, target_url, hosts)
    }

    fn website_backend(id: &str, backend: &str, hosts: &[String]) -> Result<Self, ApiError> {
        if uuid::Uuid::parse_str(backend).is_err() {
            return Err(ApiError::Validation);
        }
        Self::website_url(
            id,
            &format!("http://{}:80", label_name(backend, "wordpress")),
            hosts,
        )
    }

    fn website_url(id: &str, url: &str, hosts: &[String]) -> Result<Self, ApiError> {
        if uuid::Uuid::parse_str(id).is_err()
            || hosts.is_empty()
            || hosts.len() > 50
            || hosts.iter().any(|h| !hostname(h))
        {
            return Err(ApiError::Validation);
        }
        let key = format!("site-{id}");
        Ok(Self {
            http: Http {
                middlewares: BTreeMap::new(),
                routers: BTreeMap::from([(
                    key.clone(),
                    Router {
                        rule: hosts
                            .iter()
                            .map(|h| format!("Host(`{h}`)"))
                            .collect::<Vec<_>>()
                            .join(" || "),
                        entry_points: vec!["web".into()],
                        service: key.clone(),
                        tls: None,
                        middlewares: vec![],
                    },
                )]),
                services: BTreeMap::from([(
                    key,
                    Service {
                        load_balancer: LoadBalancer {
                            servers: vec![Backend { url: url.into() }],
                        },
                    },
                )]),
            },
        })
    }
    fn with_tls(
        mut self,
        id: &str,
        hosts: &[String],
        tls_hosts: &BTreeSet<String>,
    ) -> Result<Self, ApiError> {
        let key = format!("site-{id}");
        for hostname in tls_hosts {
            if !hosts.contains(hostname) || !eligible_acme_hostname(hostname) {
                return Err(ApiError::Validation);
            }
            self.http.routers.insert(
                format!("{key}-tls-{hostname}"),
                Router {
                    rule: format!("Host(`{hostname}`)"),
                    entry_points: vec!["websecure".into()],
                    service: key.clone(),
                    tls: Some(RouterTls {
                        cert_resolver: "syscraft",
                    }),
                    middlewares: vec![],
                },
            );
        }
        Ok(self)
    }
    fn with_redirects(
        mut self,
        id: &str,
        hosts: &[String],
        redirects: &BTreeMap<String, bool>,
        destinations: &BTreeMap<String, crate::hosting::RedirectDestination>,
        port: u16,
        primary_https: bool,
    ) -> Result<Self, ApiError> {
        if redirects.is_empty() && !primary_https {
            return Ok(self);
        }
        let base = format!("site-{id}");
        let primary = &hosts[0];
        self.http
            .routers
            .get_mut(&base)
            .ok_or(ApiError::Internal)?
            .rule = hosts
            .iter()
            .filter(|hostname| !redirects.contains_key(*hostname))
            .map(|hostname| format!("Host(`{hostname}`)"))
            .collect::<Vec<_>>()
            .join(" || ");
        let origin = if primary_https {
            format!("https://{primary}")
        } else if port == 80 {
            format!("http://{primary}")
        } else {
            format!("http://{primary}:{port}")
        };
        if primary_https {
            let redirect = format!("{base}-https");
            self.http.middlewares.insert(
                redirect.clone(),
                RouteMiddleware::Redirect(RedirectMiddleware {
                    redirect_regex: RedirectRegex {
                        regex: "^http://[^/?#]+(/.*)$",
                        replacement: format!("{origin}${{1}}"),
                        permanent: false,
                    },
                }),
            );
            self.http
                .routers
                .get_mut(&base)
                .ok_or(ApiError::Internal)?
                .middlewares
                .push(format!("{redirect}@file"));
        }
        for (hostname, permanent) in redirects {
            if !hosts.iter().skip(1).any(|host| host == hostname) {
                return Err(ApiError::Validation);
            }
            let target = if let Some(destination) = destinations.get(hostname) {
                let target = &destination.hostname;
                if !self::hostname(target) || target == hostname {
                    return Err(ApiError::Validation);
                }
                if destination.https {
                    format!("https://{target}")
                } else if port == 80 {
                    format!("http://{target}")
                } else {
                    format!("http://{target}:{port}")
                }
            } else {
                origin.clone()
            };
            let key = format!("{base}-redirect-{hostname}");
            self.http.middlewares.insert(
                key.clone(),
                RouteMiddleware::Redirect(RedirectMiddleware {
                    redirect_regex: RedirectRegex {
                        regex: "^http://[^/?#]+(/.*)$",
                        replacement: format!("{target}${{1}}"),
                        permanent: *permanent,
                    },
                }),
            );
            self.http.routers.insert(
                key.clone(),
                Router {
                    rule: format!("Host(`{hostname}`)"),
                    entry_points: vec!["web".into()],
                    service: base.clone(),
                    tls: None,
                    middlewares: vec![format!("{key}@file")],
                },
            );
        }
        Ok(self)
    }

    fn with_protection(
        mut self,
        id: &str,
        protection: &WebsiteRouteProtection,
    ) -> Result<Self, ApiError> {
        protection.validate()?;
        if protection.is_empty() {
            return Ok(self);
        }
        let base = format!("site-{id}");
        let tls_prefix = format!("{base}-tls-");
        let mut attached = Vec::new();
        if !protection.allowed_cidrs.is_empty() {
            let name = format!("{base}-allow");
            self.http.middlewares.insert(
                name.clone(),
                RouteMiddleware::IpAllowList(IpAllowListMiddleware {
                    ip_allow_list: IpAllowListSpec {
                        source_range: protection.allowed_cidrs.clone(),
                    },
                }),
            );
            attached.push(format!("{name}@file"));
        }
        if let Some(entry) = &protection.basic_auth_entry {
            let name = format!("{base}-auth");
            self.http.middlewares.insert(
                name.clone(),
                RouteMiddleware::BasicAuth(BasicAuthMiddleware {
                    basic_auth: BasicAuthSpec {
                        users: vec![entry.clone()],
                        remove_header: true,
                    },
                }),
            );
            attached.push(format!("{name}@file"));
        }
        if protection.block_indexing {
            let name = format!("{base}-noindex");
            self.http.middlewares.insert(
                name.clone(),
                RouteMiddleware::Headers(HeadersMiddleware {
                    headers: HeadersSpec {
                        custom_response_headers: BTreeMap::from([(
                            "X-Robots-Tag".into(),
                            "noindex, nofollow".into(),
                        )]),
                    },
                }),
            );
            attached.push(format!("{name}@file"));
        }
        for (router_name, router) in &mut self.http.routers {
            if router_name == &base || router_name.starts_with(&tls_prefix) {
                router.middlewares.extend(attached.iter().cloned());
            }
        }
        Ok(self)
    }
}

pub async fn ensure(
    store: &Store,
    op: &Operation,
    server: &str,
    settings: &Settings,
) -> Result<Owned, ApiError> {
    settings.validate()?;
    if !store
        .journal
        .lock()
        .await
        .resources
        .contains_key(&component(server, "proxy"))
    {
        // Fail before creating anything when this host already has a listener. Engine admission
        // also checks published bindings; its create/start remains authoritative for remote daemons.
        let http =
            tokio::net::TcpListener::bind((std::net::Ipv4Addr::UNSPECIFIED, settings.http_port))
                .await
                .map_err(|_| ApiError::Conflict)?;
        let https =
            tokio::net::TcpListener::bind((std::net::Ipv4Addr::UNSPECIFIED, settings.https_port))
                .await
                .map_err(|_| ApiError::Conflict)?;
        drop((http, https));
    }
    let base = resource(
        store,
        op,
        server,
        "base",
        Action::NetworkCreate {
            name: label_name(server, "base"),
        },
    )
    .await?;
    let volume = resource(
        store,
        op,
        server,
        "routes",
        Action::VolumeCreate {
            name: label_name(server, "routes"),
        },
    )
    .await?;
    let certificates = resource(
        store,
        op,
        server,
        "certificates",
        Action::VolumeCreate {
            name: label_name(server, "certificates"),
        },
    )
    .await?;
    // Existing managed installations are verified and reused, never recreated implicitly.
    let mut c = config(
        label_name(server, "proxy"),
        IMAGE.into(),
        BTreeMap::new(),
        vec![
            Mount {
                resource_id: volume.resource_id,
                destination: DIRECTORY.into(),
                read_only: false,
            },
            Mount {
                resource_id: certificates.resource_id,
                destination: "/var/lib/traefik".into(),
                read_only: false,
            },
        ],
        vec![base.resource_id],
        128,
        0.5,
    );
    c.command = settings.arguments();
    c.ports = vec![
        Port {
            host: settings.http_port,
            container: 8080,
            protocol: "tcp".into(),
        },
        Port {
            host: settings.https_port,
            container: 8443,
            protocol: "tcp".into(),
        },
    ];
    let proxy = resource(
        store,
        op,
        server,
        "proxy",
        Action::ContainerCreate {
            config: Box::new(c),
        },
    )
    .await?;
    start(&connect()?, store, &proxy).await?;
    Ok(proxy)
}

pub(crate) async fn api(docker: &Docker, proxy: &Owned, path: &str) -> Result<Value, ApiError> {
    if !["/api/rawdata", "/api/version"].contains(&path) {
        return Err(ApiError::Forbidden);
    }
    let output = exec(
        docker,
        &proxy.docker_id,
        vec![
            "wget".into(),
            "-qO-".into(),
            "-T".into(),
            "3".into(),
            format!("http://127.0.0.1:9000{path}"),
        ],
        vec![],
        None,
    )
    .await?;
    serde_json::from_str(&output).map_err(|_| ApiError::Conflict)
}
async fn file_command(
    docker: &Docker,
    proxy: &Owned,
    command: &str,
    names: &[&str],
) -> Result<(), ApiError> {
    if !["mv", "cp", "rm"].contains(&command)
        || names.iter().any(|n| n.contains('/') || n.contains(".."))
    {
        return Err(ApiError::Forbidden);
    }
    let mut argv = vec![command.into(), "-f".into(), "--".into()];
    argv.extend(names.iter().map(|n| format!("{DIRECTORY}/{n}")));
    exec(docker, &proxy.docker_id, argv, vec![], None).await?;
    Ok(())
}
pub(crate) fn effective(actual: &Value, expected: &Value) -> bool {
    let middlewares_match = expected["http"]["middlewares"]
        .as_object()
        .is_none_or(|items| {
            items.iter().all(|(name, configuration)| {
                let observed = &actual["middlewares"][format!("{name}@file")];
                if observed["status"] != "enabled" {
                    return false;
                }
                if configuration["redirectRegex"].is_object() {
                    let spec = &configuration["redirectRegex"];
                    let redirect = &observed["redirectRegex"];
                    return redirect["regex"] == spec["regex"]
                        && redirect["replacement"] == spec["replacement"]
                        && redirect["permanent"].as_bool().unwrap_or(false) == spec["permanent"];
                }
                if configuration["ipAllowList"].is_object() {
                    return observed["ipAllowList"]["sourceRange"]
                        == configuration["ipAllowList"]["sourceRange"];
                }
                if configuration["basicAuth"].is_object() {
                    return observed["basicAuth"]["users"] == configuration["basicAuth"]["users"];
                }
                if configuration["headers"].is_object() {
                    return observed["headers"]["customResponseHeaders"]
                        == configuration["headers"]["customResponseHeaders"];
                }
                true
            })
        });
    middlewares_match
        && ["routers", "services"].iter().all(|kind| {
            expected["http"][kind].as_object().is_none_or(|items| {
                items.iter().all(|(key, value)| {
                    let actual = &actual[kind][format!("{key}@file")];
                    actual["status"] == "enabled"
                        && if *kind == "routers" {
                            actual["middlewares"]
                                .as_array()
                                .map_or(&[][..], |v| v.as_slice())
                                == value["middlewares"]
                                    .as_array()
                                    .map_or(&[][..], |v| v.as_slice())
                                && actual["rule"] == value["rule"]
                                && actual["service"] == value["service"]
                                && actual["entryPoints"] == value["entryPoints"]
                                && actual["tls"]["certResolver"] == value["tls"]["certResolver"]
                        } else {
                            actual["loadBalancer"]["servers"] == value["loadBalancer"]["servers"]
                        }
                })
            })
        })
}
async fn wait_effective(
    docker: &Docker,
    proxy: &Owned,
    id: &str,
    expected: &Value,
) -> Result<(), ApiError> {
    let routers = expected["http"]["routers"]
        .as_object()
        .ok_or(ApiError::Internal)?;
    let tls_prefix = format!("site-{id}-tls-");
    let redirect_prefix = format!("site-{id}-redirect-");
    for _ in 0..24 {
        if api(docker, proxy, "/api/rawdata")
            .await
            .is_ok_and(|actual| {
                effective(&actual, expected)
                    && actual["routers"].as_object().is_some_and(|observed| {
                        observed.keys().all(|name| {
                            !(name.starts_with(&tls_prefix) || name.starts_with(&redirect_prefix))
                                || name
                                    .strip_suffix("@file")
                                    .is_none_or(|key| routers.contains_key(key))
                        })
                    })
            })
        {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    Err(ApiError::Conflict)
}
#[derive(Clone, Default)]
pub(crate) struct WebsiteRoutePolicy {
    pub tls_hosts: BTreeSet<String>,
    pub redirects: BTreeMap<String, bool>,
    pub redirect_destinations: BTreeMap<String, crate::hosting::RedirectDestination>,
    pub primary_https: bool,
    pub backend_site: Option<String>,
    pub backend_target: Option<String>,
    pub protection: Option<WebsiteRouteProtection>,
}

/// The old live file survives until an atomic rename. Failure restores and verifies its contents.
pub async fn apply_website(
    store: &Store,
    server: &str,
    id: &str,
    hosts: &[String],
) -> Result<(), ApiError> {
    let policy = store
        .journal
        .lock()
        .await
        .websites
        .get(id)
        .map(crate::hosting::WebsiteRecord::route_policy)
        .unwrap_or_default();
    write_website_routes(store, server, id, hosts, &policy, false).await
}

pub(crate) async fn remove_website(store: &Store, server: &str, id: &str) -> Result<(), ApiError> {
    let docker = connect()?;
    if let Ok(proxy) = own(store, &component(server, "proxy"), "container").await {
        match verify(&docker, &proxy, store).await {
            Ok(_) => {
                upload(
                    &docker,
                    &proxy.docker_id,
                    DIRECTORY,
                    &format!("site-{id}.yaml"),
                    b"{}",
                )
                .await?;
            }
            Err(ApiError::NotFound) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub(crate) async fn edit_website_routes(
    store: &Store,
    server: &str,
    id: &str,
    hosts: &[String],
    policy: &WebsiteRoutePolicy,
) -> Result<(), ApiError> {
    write_website_routes(store, server, id, hosts, policy, true).await
}

async fn write_website_routes(
    store: &Store,
    server: &str,
    id: &str,
    hosts: &[String],
    policy: &WebsiteRoutePolicy,
    require_existing_route: bool,
) -> Result<(), ApiError> {
    let docker = connect()?;
    let proxy = own(store, &component(server, "proxy"), "container").await?;
    let observed = verify(&docker, &proxy, store).await?;
    if policy.primary_https
        && hosts
            .first()
            .is_none_or(|host| !policy.tls_hosts.contains(host))
    {
        return Err(ApiError::Validation);
    }
    let mut dynamic = if let Some(backend) = &policy.backend_site {
        {
            let journal = store.journal.lock().await;
            if !journal.websites.get(backend).is_some_and(|site| {
                site.server_id == server && !site.deleted && !site.restore_pending
            }) {
                return Err(ApiError::Forbidden);
            }
        }
        let application = own(store, &component(backend, "wordpress"), "container").await?;
        if application.project_id != *backend
            || verify(&docker, &application, store).await?["State"]["Running"] != true
        {
            return Err(ApiError::Conflict);
        }
        Dynamic::website_backend(id, backend, hosts)?
    } else if let Some(target_url) = &policy.backend_target {
        Dynamic::website_target(id, target_url, hosts)?
    } else {
        Dynamic::website(id, hosts)?
    }
    .with_tls(id, hosts, &policy.tls_hosts)?;
    if !policy.redirects.is_empty() || policy.primary_https {
        dynamic = dynamic.with_redirects(
            id,
            hosts,
            &policy.redirects,
            &policy.redirect_destinations,
            bound_http_port(&observed)?,
            policy.primary_https,
        )?;
    }
    if let Some(protection) = &policy.protection {
        dynamic = dynamic.with_protection(id, protection)?;
    }
    if let Some(security) = store
        .journal
        .lock()
        .await
        .security_configuration
        .get(server)
        && security.policy.remediation
        && !security.exclusions.iter().any(|s| s == id)
        && (security.protect_all || security.protected_sites.iter().any(|s| s == id))
    {
        for router in dynamic.http.routers.values_mut() {
            let mut middlewares = vec![];
            if !security.policy.route_allowlist.is_empty() {
                middlewares.push("syscraft-route-allowlist@file".into());
            }
            if security.policy.rate_average > 0 {
                middlewares.push("syscraft-rate@file".into());
            }
            middlewares.push("syscraft-security@file".into());
            if security.policy.secure_headers {
                middlewares.push("syscraft-headers@file".into());
            }
            middlewares.append(&mut router.middlewares);
            router.middlewares = middlewares;
        }
    }
    let expected = serde_json::to_value(dynamic).map_err(|_| ApiError::Internal)?;
    if !policy.tls_hosts.is_empty() && observed_acme_environment(&observed).is_none() {
        return Err(ApiError::Conflict);
    }
    let managed_api = observed["Args"].as_array().is_some_and(|args| {
        args.iter()
            .any(|a| a == "--entrypoints.traefik.address=127.0.0.1:9000")
    }) || observed["Config"]["Cmd"].as_array().is_some_and(|args| {
        args.iter()
            .any(|a| a == "--entrypoints.traefik.address=127.0.0.1:9000")
    });
    let bytes = serde_json::to_vec(&expected).map_err(|_| ApiError::Internal)?;
    // Phase 5 installations retain their working static configuration until an explicit migration.
    if !managed_api {
        if require_existing_route {
            return Err(ApiError::Conflict);
        }
        return upload(
            &docker,
            &proxy.docker_id,
            DIRECTORY,
            &format!("site-{id}.yaml"),
            &bytes,
        )
        .await;
    }
    let current = api(&docker, &proxy, "/api/rawdata").await?;
    if current["routers"].as_object().is_some_and(|routers| {
        routers.iter().any(|(key, router)| {
            key != &format!("site-{id}@file")
                && !key.starts_with(&format!("site-{id}-tls-"))
                && !key.starts_with(&format!("site-{id}-redirect-"))
                && hosts.iter().any(|host| {
                    router["rule"]
                        .as_str()
                        .is_some_and(|rule| rule.contains(&format!("`{host}`")))
                })
        })
    }) {
        return Err(ApiError::Conflict);
    }
    let name = format!("site-{id}.yaml");
    let pending = format!("site-{id}.pending");
    let backup = format!("site-{id}.backup");
    let existed = !current["routers"][format!("site-{id}@file")].is_null();
    if require_existing_route && !existed {
        return Err(ApiError::Conflict);
    }
    let previous = if existed {
        let content = exec(
            &docker,
            &proxy.docker_id,
            vec!["cat".into(), format!("{DIRECTORY}/{name}")],
            vec![],
            None,
        )
        .await?;
        Some(serde_json::from_str::<Value>(&content).map_err(|_| ApiError::Conflict)?)
    } else {
        None
    };

    if existed {
        file_command(&docker, &proxy, "cp", &[&name, &backup]).await?;
    }
    upload(&docker, &proxy.docker_id, DIRECTORY, &pending, &bytes).await?;
    file_command(&docker, &proxy, "mv", &[&pending, &name])
        .await
        .map_err(|_| ApiError::Internal)?;
    if wait_effective(&docker, &proxy, id, &expected)
        .await
        .is_err()
    {
        if existed {
            file_command(&docker, &proxy, "mv", &[&backup, &name])
                .await
                .map_err(|_| ApiError::Internal)?;
            wait_effective(
                &docker,
                &proxy,
                id,
                previous.as_ref().ok_or(ApiError::Internal)?,
            )
            .await
            .map_err(|_| ApiError::Internal)?;
        } else {
            file_command(&docker, &proxy, "rm", &[&name]).await?;
        }
        return Err(ApiError::Conflict);
    }
    Ok(())
}

fn bound_http_port(actual: &Value) -> Result<u16, ApiError> {
    actual["HostConfig"]["PortBindings"]["8080/tcp"][0]["HostPort"]
        .as_str()
        .and_then(|value| value.parse::<u16>().ok())
        .filter(|port| *port > 0)
        .ok_or(ApiError::Conflict)
}
pub async fn http_port(store: &Store, server: &str, fallback: u16) -> Result<u16, ApiError> {
    let proxy = store
        .journal
        .lock()
        .await
        .resources
        .get(&component(server, "proxy"))
        .cloned();
    match proxy {
        Some(proxy) => {
            if proxy.project_id != server {
                return Err(ApiError::Forbidden);
            }
            bound_http_port(&verify(&connect()?, &proxy, store).await?)
        }
        None => Ok(fallback),
    }
}

fn observed_acme_environment(actual: &Value) -> Option<&'static str> {
    let command = actual["Config"]["Cmd"].as_array()?;
    let has = |arg: &str| command.iter().any(|value| value.as_str() == Some(arg));
    if !has(&format!("{ACME_PREFIX}.httpchallenge.entrypoint=web")) {
        return None;
    }
    for (mode, name) in [
        (AcmeEnvironment::Staging, "staging"),
        (AcmeEnvironment::Production, "production"),
    ] {
        if has(&format!("{ACME_PREFIX}.caserver={}", mode.directory()))
            && has(&format!("{ACME_PREFIX}.storage={}", mode.storage()))
        {
            return Some(name);
        }
    }
    None
}

pub async fn inspect(store: &Store, server: &str) -> Result<Value, ApiError> {
    if uuid::Uuid::parse_str(server).is_err() {
        return Err(ApiError::Validation);
    }
    let id = component(server, "proxy");
    let owned = store.journal.lock().await.resources.get(&id).cloned();
    let Some(proxy) = owned else {
        return Ok(json!({"installed":false,"status":"not_installed","resource_id":id}));
    };
    if proxy.project_id != server {
        return Err(ApiError::Forbidden);
    }
    let docker = connect()?;
    let observed = verify(&docker, &proxy, store).await?;
    let running = observed["State"]["Running"] == true;
    let version = if running {
        api(&docker, &proxy, "/api/version").await.ok()
    } else {
        None
    };
    let raw = if running {
        api(&docker, &proxy, "/api/rawdata").await.ok()
    } else {
        None
    };
    let routers: Vec<Value> = raw.as_ref().and_then(|data| data["routers"].as_object().map(|items| {
        items.iter().filter(|(name, _)| name.ends_with("@file")).map(|(name, router)| {
            let redirect = &data["middlewares"][name]["redirectRegex"];
            let redirect_permanent = (redirect.is_object()
                && data["middlewares"][name]["status"] == "enabled"
                && router["middlewares"].as_array().is_some_and(|middlewares| middlewares.iter().any(|item| item.as_str() == Some(name))))
                .then(|| redirect["permanent"].as_bool().unwrap_or(false));
            json!({
                "name": name, "rule": router["rule"], "status": router["status"],
                "service": router["service"], "entry_points": router["entryPoints"],
                "cert_resolver": router["tls"]["certResolver"], "redirect_permanent": redirect_permanent,
                "redirect_target": redirect_permanent.and_then(|_| redirect["replacement"].as_str())
                    .and_then(|replacement| replacement.strip_suffix("${1}")),
                "errors": router["error"]
            })
        }).collect()
    })).unwrap_or_default();
    Ok(
        json!({"installed":true,"resource_id":id,"docker_id":proxy.docker_id,"status":if running {"running"} else {"stopped"},
        "image":observed["Config"]["Image"],"version":version.as_ref().map(|v| &v["Version"]),
        "observation":if raw.is_some() {"available"}else{"unavailable"},"routers":routers,
        "ports":observed["NetworkSettings"]["Ports"],
        "acme_environment":observed_acme_environment(&observed)}),
    )
}

pub(crate) fn migration_arguments(
    args: &mut Vec<String>,
    settings: &Settings,
) -> Result<(), ApiError> {
    if settings.acme.is_some()
        && args
            .iter()
            .any(|arg| arg.starts_with("--certificatesresolvers."))
    {
        return Err(ApiError::Conflict);
    }
    args.retain(|arg| !arg.starts_with("--api") && !arg.starts_with("--entrypoints.traefik."));
    args.extend([
        "--entrypoints.traefik.address=127.0.0.1:9000".into(),
        "--api.insecure=true".into(),
        "--api.dashboard=false".into(),
    ]);
    args.extend(
        settings
            .arguments()
            .into_iter()
            .filter(|arg| arg.starts_with(ACME_PREFIX)),
    );
    Ok(())
}

async fn migrate(
    store: &Store,
    op: &Operation,
    spec: &ProxySpec,
    settings: &Settings,
) -> Result<(), ApiError> {
    let server = &spec.server_id;
    if store
        .journal
        .lock()
        .await
        .security_proxy_rollback
        .contains_key(server)
    {
        return Err(ApiError::Conflict);
    }

    let docker = connect()?;
    let sites = store
        .journal
        .lock()
        .await
        .websites
        .iter()
        .filter(|(_, site)| {
            site.server_id == *server
                && !site.deleted
                && !site.restore_pending
                && (site.runtime.r#type == "wordpress" || site.deployment.is_some())
        })
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    let outcome = async {
        let proxy =
            crate::security::enforcement::replace_proxy(store, op, server, None, Some(settings))
                .await?;
        for _ in 0..20 {
            if api(&docker, &proxy, "/api/rawdata")
                .await
                .is_ok_and(|data| {
                    sites
                        .iter()
                        .all(|id| data["routers"][format!("site-{id}@file")]["status"] == "enabled")
                })
            {
                return Ok(());
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
        Err(ApiError::Conflict)
    }
    .await;
    if let Err(error) = outcome {
        if store
            .journal
            .lock()
            .await
            .security_proxy_rollback
            .contains_key(server)
        {
            crate::security::enforcement::restore_proxy(store, server)
                .await
                .map_err(|_| ApiError::Internal)?;
        }
        return Err(error);
    }
    let old = store
        .journal
        .lock()
        .await
        .security_proxy_rollback
        .get(server)
        .cloned()
        .ok_or(ApiError::Internal)?;
    verify(&docker, &old, store).await?;
    docker
        .remove_container(
            &old.docker_id,
            Some(bollard::query_parameters::RemoveContainerOptions {
                force: false,
                v: false,
                ..Default::default()
            }),
        )
        .await
        .map_err(|_| ApiError::Internal)?;
    let mut journal = store.journal.lock().await;
    journal.security_proxy_rollback.remove(server);
    store.save(&journal).await
}

pub async fn execute(store: &Store, op: &Operation, spec: &ProxySpec) -> Result<(), ApiError> {
    spec.validate(op)?;
    if spec.command == "migrate" {
        migrate(
            store,
            op,
            spec,
            spec.settings.as_ref().ok_or(ApiError::Validation)?,
        )
        .await?;
    } else if let Some(settings) = &spec.settings {
        let existing = store
            .journal
            .lock()
            .await
            .resources
            .get(&op.resource_id)
            .cloned();
        if let Some(existing) = existing {
            let actual = verify(&connect()?, &existing, store).await?;
            if actual["Config"]["Cmd"] != json!(settings.arguments()) {
                return Err(ApiError::Conflict);
            }
        }
        ensure(store, op, &spec.server_id, settings).await?;
        let docker = connect()?;
        let proxy = own(store, &op.resource_id, "container").await?;
        let actual = verify(&docker, &proxy, store).await?;
        if actual["Config"]["Cmd"] != json!(settings.arguments()) {
            // Install cannot silently change existing static configuration.
            return Err(ApiError::Conflict);
        }
        let mut ready = false;
        for _ in 0..20 {
            if api(&docker, &proxy, "/api/version").await.is_ok() {
                ready = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        if !ready {
            return Err(ApiError::Conflict);
        }
    } else {
        let proxy = own(store, &op.resource_id, "container").await?;
        if proxy.project_id != spec.server_id {
            return Err(ApiError::Forbidden);
        }
        let request = match spec.command.as_str() {
            "start" => Action::ContainerStart,
            "stop" => Action::ContainerStop,
            "restart" => Action::ContainerRestart,
            _ => return Err(ApiError::Validation),
        };
        execute_internal(
            store,
            &child(op, &spec.server_id, "proxy", request, Some(proxy.docker_id)),
            true,
        )
        .await?;
    }
    let result = inspect(store, &spec.server_id).await?;
    if let Some(receipt) = store.journal.lock().await.operations.get_mut(&op.id) {
        receipt.result = Some(result);
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn route_input_cannot_escape_host_rules_or_paths() {
        let id = uuid::Uuid::new_v4().to_string();
        for host in [
            "a.localhost`)",
            "https://a.example",
            "a..example",
            "-a.example",
            "a.example/path",
            "A.example",
        ] {
            assert!(Dynamic::website(&id, &[host.into()]).is_err());
        }
        assert!(Dynamic::website("../escape", &["a.example".into()]).is_err());
        let value = serde_json::to_value(
            Dynamic::website(&id, &["a.example".into(), "www.a.example".into()]).unwrap(),
        )
        .unwrap();
        assert_eq!(
            value["http"]["routers"][format!("site-{id}")]["rule"],
            "Host(`a.example`) || Host(`www.a.example`)"
        );
    }
    #[test]
    fn canonical_urls_use_actual_public_http_binding() {
        assert_eq!(bound_http_port(&json!({"HostConfig":{"PortBindings":{"8080/tcp":[{"HostIp":"0.0.0.0","HostPort":"80"}]}}})).unwrap(), 80);
        assert!(bound_http_port(&json!({})).is_err());
        assert!(
            bound_http_port(
                &json!({"HostConfig":{"PortBindings":{"8080/tcp":[{"HostPort":"0"}]}}})
            )
            .is_err()
        );
    }
    #[test]
    fn management_never_binds_publicly_and_no_socket_provider() {
        let settings = Settings {
            http_port: 80,
            https_port: 443,
            access_logs: true,
            acme: None,
        };
        assert!(settings.validate().is_ok());
        let args = settings.arguments();
        assert!(
            args.iter()
                .any(|a| a == "--entrypoints.traefik.address=127.0.0.1:9000")
        );
        assert!(!args.iter().any(|a| a.contains("providers.docker")));
        assert!(
            Settings {
                https_port: 80,
                ..settings
            }
            .validate()
            .is_err()
        );
    }
    #[test]
    fn primary_https_redirect_targets_the_canonical_hostname_and_preserves_paths() {
        let id = uuid::Uuid::new_v4().to_string();
        let hosts = ["site.example.org".to_owned()];
        let config = Dynamic::website(&id, &hosts)
            .unwrap()
            .with_tls(&id, &hosts, &BTreeSet::from([hosts[0].clone()]))
            .unwrap()
            .with_redirects(&id, &hosts, &BTreeMap::new(), &BTreeMap::new(), 80, true)
            .unwrap();
        let data = serde_json::to_value(config).unwrap();
        let name = format!("site-{id}");
        let middleware = format!("{name}-https");
        assert_eq!(
            data["http"]["middlewares"][&middleware]["redirectRegex"]["replacement"],
            "https://site.example.org${1}"
        );
        assert_eq!(
            data["http"]["routers"][&name]["middlewares"],
            json!([format!("{middleware}@file")])
        );
        assert_eq!(
            data["http"]["routers"][format!("{name}-tls-site.example.org")]["entryPoints"],
            json!(["websecure"])
        );
    }
    #[test]
    fn redirects_only_route_assigned_aliases_to_the_primary() {
        let id = uuid::Uuid::new_v4().to_string();
        let hosts = [
            "site.example.org".to_owned(),
            "alias.example.org".to_owned(),
        ];
        let alias = hosts[1].clone();
        let config = Dynamic::website(&id, &hosts)
            .unwrap()
            .with_redirects(
                &id,
                &hosts,
                &BTreeMap::from([(alias.clone(), false)]),
                &BTreeMap::new(),
                8080,
                false,
            )
            .unwrap();
        let config = serde_json::to_value(config).unwrap();
        let base = format!("site-{id}");
        let redirect = format!("{base}-redirect-{alias}");
        assert_eq!(
            config["http"]["routers"][&base]["rule"],
            "Host(`site.example.org`)"
        );
        assert_eq!(
            config["http"]["middlewares"][&redirect]["redirectRegex"],
            json!({
                "regex": "^http://[^/?#]+(/.*)$", "replacement": "http://site.example.org:8080${1}", "permanent": false
            })
        );
        for invalid in ["site.example.org", "unassigned.example.org"] {
            assert!(
                Dynamic::website(&id, &hosts)
                    .unwrap()
                    .with_redirects(
                        &id,
                        &hosts,
                        &BTreeMap::from([(invalid.into(), true)]),
                        &BTreeMap::new(),
                        80,
                        false
                    )
                    .is_err()
            );
        }
    }
    #[test]
    fn acme_routes_are_scoped_to_explicit_hostnames() {
        let id = uuid::Uuid::new_v4().to_string();
        let hosts = ["www.example.com".into(), "alias.example.com".into()];
        let dynamic = Dynamic::website(&id, &hosts)
            .unwrap()
            .with_tls(&id, &hosts, &BTreeSet::from([hosts[1].clone()]))
            .unwrap();
        let config = serde_json::to_value(dynamic).unwrap();
        let base = format!("site-{id}");
        let tls = format!("{base}-tls-{}", hosts[1]);
        assert_eq!(
            config["http"]["routers"][&base]["entryPoints"],
            json!(["web"])
        );
        assert_eq!(
            config["http"]["routers"][&tls],
            json!({
                "entryPoints": ["websecure"], "rule": "Host(`alias.example.com`)",
                "service": base, "tls": {"certResolver": "syscraft"}
            })
        );
        assert!(
            Dynamic::website(&id, &hosts)
                .unwrap()
                .with_tls(
                    &id,
                    &hosts,
                    &BTreeSet::from(["unassigned.example.com".into()])
                )
                .is_err()
        );
        assert!(!eligible_acme_hostname("site.localhost"));
        assert!(!eligible_acme_hostname("192.0.2.1"));
    }
    #[test]
    fn acme_static_settings_use_private_storage_and_fixed_challenge_ports() {
        let mut settings = Settings {
            http_port: 80,
            https_port: 443,
            access_logs: false,
            acme: Some(AcmeSettings {
                email: "admin@example.test".into(),
                environment: AcmeEnvironment::Staging,
            }),
        };
        assert!(settings.validate().is_ok());
        let args = settings.arguments();
        assert!(args.iter().any(|arg| arg
            == "--certificatesresolvers.syscraft.acme.storage=/var/lib/traefik/acme-staging.json"));
        assert_eq!(
            observed_acme_environment(&json!({"Config":{"Cmd":args}})),
            Some("staging")
        );
        settings.http_port = 8080;
        assert!(settings.validate().is_err());
        settings.http_port = 80;
        settings.acme.as_mut().unwrap().email = "admin@example.test\n--api.insecure=true".into();
        assert!(settings.validate().is_err());
    }
    #[test]
    fn proxy_capability_is_bound_to_server_and_deterministic_owned_resource() {
        let server = uuid::Uuid::new_v4().to_string();
        let mut op = Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: component(&server, "proxy"),
            project_id: server.clone(),
            server_identity: "agent".into(),
            docker_id: None,
            request: Action::ContainerStart,
        };
        let spec = ProxySpec {
            server_id: server,
            command: "restart".into(),
            settings: None,
        };
        assert!(spec.validate(&op).is_ok());
        op.project_id = uuid::Uuid::new_v4().to_string();
        assert!(spec.validate(&op).is_err());
        op.project_id = spec.server_id.clone();
        op.resource_id = uuid::Uuid::new_v4().to_string();
        assert!(spec.validate(&op).is_err());
    }
    #[test]
    fn written_configuration_is_not_proof_of_application() {
        let id = uuid::Uuid::new_v4().to_string();
        let expected =
            serde_json::to_value(Dynamic::website(&id, &["a.example".into()]).unwrap()).unwrap();
        assert!(!effective(&json!({}), &expected));
        let mut actual = json!({"routers":{},"services":{}});
        for kind in ["routers", "services"] {
            for (name, v) in expected["http"][kind].as_object().unwrap() {
                let mut item = v.clone();
                item["status"] = json!("enabled");
                actual[kind][format!("{name}@file")] = item;
            }
        }
        assert!(effective(&actual, &expected));
        actual["routers"][format!("site-{id}@file")]["rule"] = json!("Host(`old.example`)");
        assert!(!effective(&actual, &expected));
    }
    #[test]
    fn wordpress_cutover_keeps_the_live_router_identity() {
        let live = uuid::Uuid::new_v4().to_string();
        let staging = uuid::Uuid::new_v4().to_string();
        let hostname = "live.example.com".to_owned();
        let hosts = [hostname.clone()];
        let route = Dynamic::website_backend(&live, &staging, &hosts)
            .unwrap()
            .with_tls(&live, &hosts, &BTreeSet::from([hostname]))
            .unwrap();
        let route = serde_json::to_value(route).unwrap();
        let service = format!("site-{live}");
        assert_eq!(
            route["http"]["routers"][&service]["rule"],
            "Host(`live.example.com`)"
        );
        assert_eq!(
            route["http"]["services"][&service]["loadBalancer"]["servers"][0]["url"],
            format!("http://{}:80", label_name(&staging, "wordpress")),
        );
        assert!(Dynamic::website_backend(&live, "external.example", &hosts).is_err());
    }

    #[test]
    fn route_protection_adds_and_validates_basic_auth_ip_allowlist_and_noindex() {
        let id = uuid::Uuid::new_v4().to_string();
        let hosts = ["staging.example.com".to_owned()];
        let protection = WebsiteRouteProtection {
            basic_auth_entry: Some("qa-reviewer:{SHA}5en6G6MezRroT3XKqkdPOmY/BfQ=".into()),
            allowed_cidrs: vec!["192.0.2.0/24".into(), "2001:db8::/32".into()],
            block_indexing: true,
        };
        let dynamic = Dynamic::website(&id, &hosts)
            .unwrap()
            .with_protection(&id, &protection)
            .unwrap();
        let expected = serde_json::to_value(dynamic).unwrap();
        let base = format!("site-{id}");
        assert_eq!(
            expected["http"]["middlewares"][format!("{base}-allow")]["ipAllowList"]["sourceRange"],
            json!(["192.0.2.0/24", "2001:db8::/32"])
        );
        assert_eq!(
            expected["http"]["middlewares"][format!("{base}-auth")]["basicAuth"]["removeHeader"],
            true
        );
        assert_eq!(
            expected["http"]["middlewares"][format!("{base}-noindex")]["headers"]["customResponseHeaders"]
                ["X-Robots-Tag"],
            "noindex, nofollow"
        );
        assert_eq!(
            expected["http"]["routers"][&base]["middlewares"],
            json!([
                format!("{base}-allow@file"),
                format!("{base}-auth@file"),
                format!("{base}-noindex@file")
            ])
        );

        let mut actual = json!({"routers":{},"services":{},"middlewares":{}});
        for kind in ["routers", "services", "middlewares"] {
            for (name, v) in expected["http"][kind].as_object().unwrap() {
                let mut item = v.clone();
                item["status"] = json!("enabled");
                actual[kind][format!("{name}@file")] = item;
            }
        }
        assert!(effective(&actual, &expected));

        // Reject tampered CIDR range or newline injection in basic auth.
        actual["middlewares"][format!("{base}-allow@file")]["ipAllowList"]["sourceRange"] =
            json!(["0.0.0.0/0"]);
        assert!(!effective(&actual, &expected));
        assert!(
            WebsiteRouteProtection {
                basic_auth_entry: Some("qa:{SHA}abc\n--api.insecure=true".into()),
                allowed_cidrs: vec![],
                block_indexing: false,
            }
            .validate()
            .is_err()
        );
        assert!(
            WebsiteRouteProtection {
                basic_auth_entry: None,
                allowed_cidrs: vec!["not-a-cidr/99".into()],
                block_indexing: false,
            }
            .validate()
            .is_err()
        );
    }
}
