//! Controlled WordPress orchestration. Secrets are transient signed inputs, never journal fields.
use crate::{
    docker::{connect, docker_error},
    error::ApiError,
    mutations::{execute_internal, model, own, verify},
    operations::*,
};
use bollard::{
    Docker,
    exec::{CreateExecOptions, StartExecResults},
    query_parameters::*,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use tokio::io::AsyncWriteExt;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Php {
    pub version: String,
    pub memory_mib: u32,
    pub upload_mib: u32,
    pub execution_seconds: u32,
    pub opcache: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Runtime {
    pub r#type: String,
    pub version_policy: String,
    pub php: Php,
    pub cpu_cores: f64,
    pub memory_mib: u32,
    pub restart_policy: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<crate::github::Configuration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git: Option<Value>,
}
const WORDPRESS_IMAGE_VERSION: &str = "7.1.3";
const WORDPRESS_CLI_VERSION: &str = "2.12.0";

fn valid_php_version(version: &str) -> bool {
    let Some((major, minor)) = version.split_once('.') else {
        return false;
    };
    let component = |value: &str| {
        (1..=2).contains(&value.len())
            && value.bytes().all(|byte| byte.is_ascii_digit())
            && (value.len() == 1 || !value.starts_with('0'))
    };
    component(major) && major != "0" && component(minor)
}

fn wordpress_image(php: &str) -> String {
    if matches!(php, "8.3" | "8.4") {
        format!("wordpress:{WORDPRESS_IMAGE_VERSION}-php{php}-apache")
    } else {
        format!("wordpress:php{php}-apache")
    }
}

fn wordpress_cli_image(php: &str) -> String {
    if matches!(php, "8.3" | "8.4") {
        format!("wordpress:cli-{WORDPRESS_CLI_VERSION}-php{php}")
    } else {
        format!("wordpress:cli-php{php}")
    }
}

const DEFAULT_NGINX_IMAGE: &str = "nginx:1.27-alpine";

impl Runtime {
    fn validate(&self) -> Result<(), ApiError> {
        if self.r#type == "default-nginx" {
            if self.github.is_some()
                || self.git.is_some()
                || !self.cpu_cores.is_finite()
                || !(0.1..=16.).contains(&self.cpu_cores)
                || !(256..=16384).contains(&self.memory_mib)
                || !["no", "always", "on-failure", "unless-stopped"]
                    .contains(&self.restart_policy.as_str())
            {
                return Err(ApiError::Validation);
            }
            return Ok(());
        }
        if self.r#type == "git-static" || self.r#type == "git-docker" {
            return Ok(());
        }
        if self.r#type != "wordpress" {
            return crate::github::validate_runtime(self);
        }
        let p = &self.php;
        if self.github.is_some()
            || self.version_policy != "stable"
            || !valid_php_version(&p.version)
            || !(32..=2048).contains(&p.memory_mib)
            || !(2..=512).contains(&p.upload_mib)
            || p.upload_mib > p.memory_mib
            || !(30..=300).contains(&p.execution_seconds)
            || !(256..=16384).contains(&self.memory_mib)
            || p.memory_mib > self.memory_mib - 64
            || !self.cpu_cores.is_finite()
            || !(0.1..=16.).contains(&self.cpu_cores)
            || !["no", "always", "on-failure", "unless-stopped"]
                .contains(&self.restart_policy.as_str())
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Secrets {
    pub database_password: String,
    pub admin_password: String,
    pub admin_username: String,
    pub admin_email: String,
    pub language: String,
    pub salts: BTreeMap<String, String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum DomainChange {
    Add {
        hostname: String,
    },
    Remove {
        hostname: String,
    },
    Promote {
        hostname: String,
        permanent: Option<bool>,
    },
    RequestCertificate {
        hostname: String,
    },
    DisableTls {
        hostname: String,
    },
    UseHttps {
        hostname: String,
    },
    UseHttp {
        hostname: String,
    },
    SetRedirect {
        hostname: String,
        permanent: bool,
    },
    SetCrossSiteRedirect {
        hostname: String,
        target_website_id: String,
        permanent: bool,
    },
    ClearRedirect {
        hostname: String,
    },
}
impl DomainChange {
    fn apply(&self, current: &[String]) -> Result<Vec<String>, ApiError> {
        let mut hosts = current.to_vec();
        match self {
            Self::Add { hostname: name }
                if hostname(name) && hosts.len() < 50 && !hosts.contains(name) =>
            {
                hosts.push(name.clone());
            }
            Self::Remove { hostname: name } if hosts.iter().skip(1).any(|host| host == name) => {
                hosts.retain(|host| host != name);
            }
            Self::Promote { hostname: name, .. } => {
                let position = hosts
                    .iter()
                    .position(|host| host == name)
                    .filter(|position| *position > 0)
                    .ok_or(ApiError::Validation)?;
                let promoted = hosts.remove(position);
                hosts.insert(0, promoted);
            }
            Self::RequestCertificate { hostname: name } | Self::DisableTls { hostname: name }
                if hosts.contains(name) => {}
            Self::UseHttps { hostname } | Self::UseHttp { hostname }
                if hosts.first() == Some(hostname) => {}
            Self::SetRedirect { hostname, .. }
            | Self::SetCrossSiteRedirect { hostname, .. }
            | Self::ClearRedirect { hostname }
                if hosts.iter().skip(1).any(|host| host == hostname) => {}
            _ => return Err(ApiError::Validation),
        }
        Ok(hosts)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StagingSafetyConfig {
    pub block_emails: bool,
    pub block_cron: bool,
    pub block_webhooks: bool,
    pub disable_indexing: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebsiteTransferSource {
    pub source_website_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_managed_database: Option<crate::backup::adapters::DatabaseSource>,
    #[serde(default = "default_transfer_flag")]
    pub copy_files: bool,
    #[serde(default = "default_transfer_flag")]
    pub copy_database: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_primary_url: Option<String>,
}

fn default_transfer_flag() -> bool {
    true
}

impl WebsiteTransferSource {
    fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        if uuid::Uuid::parse_str(&self.source_website_id).is_err()
            || self.source_website_id == op.resource_id
            || (!self.copy_files && !self.copy_database)
        {
            return Err(ApiError::Validation);
        }
        if let Some(source_db) = &self.source_managed_database
            && (uuid::Uuid::parse_str(&source_db.instance_id).is_err()
                || uuid::Uuid::parse_str(&source_db.database_id).is_err()
                || !hex(&source_db.admin_password.0))
        {
            return Err(ApiError::Validation);
        }
        if let Some(url_str) = &self.source_primary_url {
            let parsed = url::Url::parse(url_str).map_err(|_| ApiError::Validation)?;
            if !matches!(parsed.scheme(), "http" | "https")
                || !parsed.host_str().is_some_and(hostname)
                || !parsed.username().is_empty()
                || parsed.password().is_some()
                || parsed.query().is_some()
                || parsed.fragment().is_some()
            {
                return Err(ApiError::Validation);
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WebsiteSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore: Option<Box<crate::backup::restore::WebsiteRestoreSource>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clone_source: Option<WebsiteTransferSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub staging_safety: Option<StagingSafetyConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_protection: Option<crate::proxy::WebsiteRouteProtection>,
    #[serde(default)]
    pub github_token: Option<String>,
    #[serde(default)]
    pub managed_database: Option<crate::database_websites::ManagedWebsiteDatabase>,
    pub server_id: String,
    pub title: String,
    pub hostnames: Vec<String>,
    pub runtime: Runtime,
    pub secrets: Secrets,
    pub database_root_password: String,
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain_change: Option<DomainChange>,
    pub wordpress_command: Option<String>,
    pub slug: Option<String>,
    pub purge_data: bool,
    pub purge_database: bool,
    pub acknowledge_no_backup: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub refresh_image: bool,
}
fn hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub(crate) fn hostname(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && !label.starts_with('-')
                && !label.ends_with('-')
        })
}
impl WebsiteSpec {
    pub fn validate(&self, op: &Operation) -> Result<(), ApiError> {
        if let Some(source) = &self.restore {
            if self.clone_source.is_some() {
                return Err(ApiError::Validation);
            }
            source.validate(op, self)?;
        }
        self.runtime.validate()?;
        if self.refresh_image
            && (self.command != "configure"
                || self.runtime.r#type != "wordpress"
                || self.slug.is_some()
                || self
                    .wordpress_command
                    .as_deref()
                    .is_some_and(|command| !matches!(command, "core_update" | "core_check")))
        {
            return Err(ApiError::Validation);
        }
        if (self.command == "domain") != self.domain_change.is_some() {
            return Err(ApiError::Validation);
        }
        if self.runtime.r#type == "default-nginx" {
            return validate_default_nginx(self, op);
        }
        if self.runtime.r#type != "wordpress" {
            if self.domain_change.is_some() {
                return Err(ApiError::Validation);
            }
            return crate::github::validate(self, op);
        }
        if let Some(source) = &self.clone_source {
            source.validate(op)?;
            if self.restore.is_some() || self.purge_data || self.purge_database {
                return Err(ApiError::Validation);
            }
            if source.copy_database
                && (self.managed_database.is_none() || source.source_managed_database.is_none())
            {
                return Err(ApiError::Validation);
            }
        }
        if let Some(protection) = &self.route_protection {
            protection.validate()?;
        }
        if matches!(
            self.command.as_str(),
            "clone" | "staging_refresh" | "staging_promote"
        ) && self.clone_source.is_none()
            && !(self.command == "clone" && self.restore.is_some())
        {
            return Err(ApiError::Validation);
        }
        if let Some(binding) = &self.managed_database {
            binding.validate(&op.resource_id)?;
            if self.purge_database {
                return Err(ApiError::Validation);
            }
        }

        if uuid::Uuid::parse_str(&self.server_id).is_err()
            || op.project_id != op.resource_id
            || self.title.is_empty()
            || self.title.len() > 160
            || self.title.contains('\0')
            || self.hostnames.is_empty()
            || self.hostnames.len() > 50
            || self
                .hostnames
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.hostnames.len()
            || self.hostnames.iter().any(|v| !hostname(v))
            || !hex(&self.database_root_password)
            || !hex(&self.secrets.database_password)
            || self.secrets.salts.len() != 8
            || self.secrets.salts.iter().any(|(k, v)| {
                ![
                    "AUTH_KEY",
                    "SECURE_AUTH_KEY",
                    "LOGGED_IN_KEY",
                    "NONCE_KEY",
                    "AUTH_SALT",
                    "SECURE_AUTH_SALT",
                    "LOGGED_IN_SALT",
                    "NONCE_SALT",
                ]
                .contains(&k.as_str())
                    || !hex(v)
            })
            || self.secrets.admin_password.len() < 16
            || self.secrets.admin_password.len() > 128
            || self.secrets.admin_password.contains(['\0', '\n', '\r'])
            || !name(&self.secrets.admin_username)
            || self.secrets.admin_email.len() > 254
            || !self.secrets.admin_email.contains('@')
            || self.secrets.admin_email.contains(['\0', '\n'])
            || !["en_US", "de_DE", "fr_FR", "es_ES", "it_IT", "nl_NL"]
                .contains(&self.secrets.language.as_str())
            || ![
                "deploy",
                "clone",
                "staging_refresh",
                "staging_promote",
                "staging_protect",
                "start",
                "stop",
                "restart",
                "delete",
                "configure",
                "wordpress",
                "domain",
            ]
            .contains(&self.command.as_str())
        {
            return Err(ApiError::Validation);
        }
        if (self.purge_data || self.purge_database) && self.command != "delete" {
            return Err(ApiError::Validation);
        }
        if self.command == "wordpress" {
            let command = self
                .wordpress_command
                .as_deref()
                .ok_or(ApiError::Validation)?;
            wordpress_arguments(command, self.slug.as_deref())?;
        } else if !self.refresh_image && (self.wordpress_command.is_some() || self.slug.is_some()) {
            return Err(ApiError::Validation);
        }

        if (self.purge_data
            || self.purge_database
            || self.command == "configure"
            || self
                .wordpress_command
                .as_ref()
                .is_some_and(|v| v.contains("update")))
            && !self.acknowledge_no_backup
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RedirectDestination {
    pub website_id: String,
    pub hostname: String,
    pub https: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WebsiteRecord {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restore_pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_backend: Option<String>,
    #[serde(default)]
    pub deployment: Option<Value>,
    #[serde(default)]
    pub managed_database: Option<crate::database_websites::WebsiteDatabaseReference>,
    pub server_id: String,
    pub hostnames: Vec<String>,
    #[serde(default)]
    pub tls_hosts: std::collections::BTreeSet<String>,
    #[serde(default)]
    pub redirects: BTreeMap<String, bool>,
    #[serde(default)]
    pub redirect_destinations: BTreeMap<String, RedirectDestination>,
    #[serde(default)]
    pub primary_https: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_protection: Option<crate::proxy::WebsiteRouteProtection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend_target: Option<String>,
    pub runtime: Runtime,
    pub steps: Vec<String>,
    pub desired: String,
    pub wordpress: Option<Value>,
    pub deleted: bool,
    pub retained_data: bool,
    pub retained_database: bool,
}
impl WebsiteRecord {
    pub(crate) fn route_policy(&self) -> crate::proxy::WebsiteRoutePolicy {
        crate::proxy::WebsiteRoutePolicy {
            tls_hosts: self.tls_hosts.clone(),
            redirects: self.redirects.clone(),
            redirect_destinations: self.redirect_destinations.clone(),
            primary_https: self.primary_https,
            backend_site: self.recovery_backend.clone(),
            backend_target: self.backend_target.clone(),
            protection: self.route_protection.clone(),
        }
    }
}
pub fn component(site: &str, role: &str) -> String {
    let hash = Sha256::digest(format!("syscraft-hosting-v1/{site}/{role}"));
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash[..16]);
    bytes[6] = (bytes[6] & 15) | 128;
    bytes[8] = (bytes[8] & 63) | 128;
    uuid::Uuid::from_bytes(bytes).to_string()
}
pub(crate) fn label_name(site: &str, role: &str) -> String {
    format!("syscraft-{}-{role}", site.replace('-', ""))
}
pub(crate) fn database_names(site: &str) -> (String, String) {
    let id = site.replace('-', "");
    (format!("syscraft_wp_{id}"), format!("fw_{}", &id[..24]))
}
pub(crate) fn child(
    op: &Operation,
    owner: &str,
    role: &str,
    request: Action,
    docker_id: Option<String>,
) -> Operation {
    Operation {
        id: component(&op.id, role),
        resource_id: component(owner, role),
        project_id: owner.into(),
        server_identity: op.server_identity.clone(),
        docker_id,
        request,
    }
}
pub(crate) async fn step(store: &Store, op: &Operation, name: &str) -> Result<(), ApiError> {
    let mut j = store.journal.lock().await;
    let site = j
        .websites
        .get_mut(&op.resource_id)
        .ok_or(ApiError::Internal)?;
    if !site.steps.iter().any(|v| v == name) {
        site.steps.push(name.into());
    }
    let steps = site.steps.clone();
    if let Some(receipt) = j.operations.get_mut(&op.id) {
        receipt.progress = (10 + steps.len() * 7).min(95) as u8;
        receipt.result = Some(json!({"steps":steps}));
    }
    store.save(&j).await
}
pub(crate) async fn resource(
    store: &Store,
    op: &Operation,
    owner: &str,
    role: &str,
    request: Action,
) -> Result<Owned, ApiError> {
    let id = component(owner, role);
    let existing = store.journal.lock().await.resources.get(&id).cloned();
    if let Some(owned) = existing {
        let kind = match &request {
            Action::ContainerCreate { .. } => "container",
            Action::VolumeCreate { .. } => "volume",
            Action::NetworkCreate { .. } => "network",
            _ => return Err(ApiError::Forbidden),
        };
        if owned.project_id != owner || owned.kind != kind {
            return Err(ApiError::Forbidden);
        }
        verify(&connect()?, &owned, store).await?;
        return Ok(owned);
    }
    execute_internal(store, &child(op, owner, role, request, None), true).await?;
    store
        .journal
        .lock()
        .await
        .resources
        .get(&id)
        .cloned()
        .ok_or(ApiError::Internal)
}
pub(crate) fn config(
    name: String,
    image: String,
    environment: BTreeMap<String, String>,
    mounts: Vec<Mount>,
    networks: Vec<String>,
    memory: u32,
    cpu: f64,
) -> ContainerConfig {
    ContainerConfig {
        name,
        image,
        command: vec![],
        environment,
        ports: vec![],
        mounts,
        networks,
        restart_policy: "unless-stopped".into(),
        limits: Limits {
            nano_cpus: (cpu * 1e9) as i64,
            memory_bytes: memory as i64 * 1024 * 1024,
        },
        healthcheck: vec![],
        labels: BTreeMap::new(),
    }
}
pub(crate) async fn start(docker: &Docker, store: &Store, owned: &Owned) -> Result<(), ApiError> {
    if verify(docker, owned, store).await?["State"]["Running"] != true {
        docker
            .start_container(&owned.docker_id, None::<StartContainerOptions>)
            .await
            .map_err(docker_error)?;
    }
    Ok(())
}
pub(crate) async fn upload(
    docker: &Docker,
    id: &str,
    path: &str,
    name: &str,
    content: &[u8],
) -> Result<(), ApiError> {
    let mut archive = tar::Builder::new(Vec::new());
    let mut h = tar::Header::new_gnu();
    h.set_size(content.len() as u64);
    h.set_mode(0o644);
    h.set_uid(33);
    h.set_gid(33);
    h.set_cksum();
    archive
        .append_data(&mut h, name, content)
        .map_err(|_| ApiError::Internal)?;
    let bytes = archive.into_inner().map_err(|_| ApiError::Internal)?;
    docker
        .upload_to_container(
            id,
            Some(UploadToContainerOptions {
                path: path.into(),
                ..Default::default()
            }),
            bollard::body_full(bytes.into()),
        )
        .await
        .map_err(docker_error)
}
pub(crate) fn render_staging_safety_mu_plugin(safety: &StagingSafetyConfig) -> String {
    let mut lines = vec![
        "<?php".to_string(),
        "/**".to_string(),
        " * Plugin Name: SysCraft Staging Safety".to_string(),
        " * Description: Generated by SysCraft to isolate staging environments from external side effects.".to_string(),
        " */".to_string(),
        "if (!defined('ABSPATH')) { exit; }".to_string(),
    ];
    if safety.block_emails {
        lines.push("add_filter('pre_wp_mail', '__return_false', PHP_INT_MAX);".to_string());
    }
    if safety.block_cron {
        lines.push(
            "if (!defined('DISABLE_WP_CRON')) { define('DISABLE_WP_CRON', true); }".to_string(),
        );
        lines
            .push("add_filter('cron_schedules', '__return_empty_array', PHP_INT_MAX);".to_string());
    }
    if safety.block_webhooks {
        lines.push(
            "add_filter('pre_http_request', function ($pre, $parsed_args, $url) {\n    if (!is_string($url)) { return $pre; }\n    $host = parse_url($url, PHP_URL_HOST);\n    $site_host = parse_url(home_url(), PHP_URL_HOST);\n    $local_hosts = ['127.0.0.1', 'localhost', '::1'];\n    if ($site_host) { $local_hosts[] = strtolower($site_host); }\n    if (is_string($host) && in_array(strtolower($host), $local_hosts, true)) { return $pre; }\n    return new WP_Error('syscraft_staging_external_blocked', 'Outbound external HTTP requests and webhooks are disabled in SysCraft staging.');\n}, PHP_INT_MAX, 3);".to_string(),
        );
    }
    if safety.disable_indexing {
        lines.push("add_filter('pre_option_blog_public', static function () { return '0'; }, PHP_INT_MAX);".to_string());
        lines.push("add_action('send_headers', static function () { if (!headers_sent()) { header('X-Robots-Tag: noindex, nofollow', true); } });".to_string());
    }
    lines.join("\n") + "\n"
}

async fn apply_staging_safety(
    docker: &Docker,
    app: &Owned,
    safety: Option<&StagingSafetyConfig>,
) -> Result<(), ApiError> {
    let Some(safety) = safety else {
        return Ok(());
    };
    if !safety.block_emails
        && !safety.block_cron
        && !safety.block_webhooks
        && !safety.disable_indexing
    {
        exec(
            docker,
            &app.docker_id,
            vec![
                "rm".into(),
                "-f".into(),
                "/var/www/html/wp-content/mu-plugins/syscraft-staging-safety.php".into(),
            ],
            vec![],
            None,
        )
        .await?;
        return Ok(());
    }
    exec(
        docker,
        &app.docker_id,
        vec![
            "mkdir".into(),
            "-p".into(),
            "/var/www/html/wp-content/mu-plugins".into(),
        ],
        vec![],
        None,
    )
    .await?;
    let plugin = render_staging_safety_mu_plugin(safety);
    upload(
        docker,
        &app.docker_id,
        "/var/www/html/wp-content/mu-plugins",
        "syscraft-staging-safety.php",
        plugin.as_bytes(),
    )
    .await?;
    exec(
        docker,
        &app.docker_id,
        vec![
            "chown".into(),
            "33:33".into(),
            "/var/www/html/wp-content/mu-plugins/syscraft-staging-safety.php".into(),
        ],
        vec![],
        None,
    )
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn sync_wordpress_urls(
    docker: &Docker,
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
    app: &Owned,
    routing_http_port: u16,
    expected_source_url: Option<&str>,
    primary_https: bool,
) -> Result<(), ApiError> {
    wp(
        docker,
        store,
        op,
        spec,
        vec!["core".into(), "is-installed".into()],
        None,
    )
    .await?;
    let url = origin(&spec.hostnames[0], routing_http_port, primary_https);
    let archived_home = wp(
        docker,
        store,
        op,
        spec,
        vec!["option".into(), "get".into(), "home".into()],
        None,
    )
    .await?;
    let archived_home = archived_home.trim();
    let parsed = url::Url::parse(archived_home).map_err(|_| ApiError::Conflict)?;
    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.host_str().is_some_and(hostname)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(ApiError::Conflict);
    }
    if archived_home != url {
        wp(
            docker,
            store,
            op,
            spec,
            vec![
                "search-replace".into(),
                archived_home.into(),
                url.clone(),
                "--skip-columns=guid".into(),
            ],
            None,
        )
        .await?;
    }
    if let Some(source_url) = expected_source_url
        .map(str::trim)
        .filter(|s| *s != archived_home && *s != url)
    {
        wp(
            docker,
            store,
            op,
            spec,
            vec![
                "search-replace".into(),
                source_url.into(),
                url.clone(),
                "--skip-columns=guid".into(),
            ],
            None,
        )
        .await?;
    }
    for option in ["home", "siteurl"] {
        wp(
            docker,
            store,
            op,
            spec,
            vec!["option".into(), "update".into(), option.into(), url.clone()],
            None,
        )
        .await?;
        let observed = wp(
            docker,
            store,
            op,
            spec,
            vec!["option".into(), "get".into(), option.into()],
            None,
        )
        .await?;
        if observed.trim() != url {
            return Err(ApiError::Conflict);
        }
    }
    let _ = wp(
        docker,
        store,
        op,
        spec,
        vec!["cache".into(), "flush".into()],
        None,
    )
    .await;
    let _ = wp(
        docker,
        store,
        op,
        spec,
        vec!["rewrite".into(), "flush".into()],
        None,
    )
    .await;
    exec(
        docker,
        &app.docker_id,
        vec![
            "php".into(),
            "-r".into(),
            format!(
                "$c=stream_context_create(['http'=>['header'=>'Host: {}:{}','timeout'=>5,'follow_location'=>0,'ignore_errors'=>true]]);@file_get_contents('http://127.0.0.1/',false,$c);exit(preg_match('/^HTTP\\/\\S+ [23][0-9][0-9] /',$http_response_header[0]??'')?0:1);",
                spec.hostnames[0], routing_http_port
            ),
        ],
        vec![],
        None,
    )
    .await?;
    Ok(())
}

// No shell or user-supplied executable. Callers below provide fixed argv and bounded stdin.
pub(crate) async fn exec(
    docker: &Docker,
    id: &str,
    argv: Vec<String>,
    env: Vec<String>,
    stdin: Option<String>,
) -> Result<String, ApiError> {
    tokio::time::timeout(
        std::time::Duration::from_secs(120),
        exec_inner(docker, id, argv, env, stdin),
    )
    .await
    .map_err(|_| ApiError::Timeout)?
}

async fn exec_inner(
    docker: &Docker,
    id: &str,
    argv: Vec<String>,
    env: Vec<String>,
    stdin: Option<String>,
) -> Result<String, ApiError> {
    let created = docker
        .create_exec(
            id,
            CreateExecOptions {
                user: if argv.first().is_some_and(|v| v == "php") {
                    Some("33:33".into())
                } else {
                    None
                },
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                attach_stdin: Some(stdin.is_some()),
                cmd: Some(argv),
                env: Some(env),
                ..Default::default()
            },
        )
        .await
        .map_err(docker_error)?;
    let StartExecResults::Attached {
        mut output,
        mut input,
    } = docker
        .start_exec(&created.id, None)
        .await
        .map_err(docker_error)?
    else {
        return Err(ApiError::Internal);
    };
    if let Some(stdin) = stdin {
        input
            .write_all(stdin.as_bytes())
            .await
            .map_err(|_| ApiError::DockerUnavailable)?;
    }
    let mut bytes = Vec::new();
    while let Some(frame) = output.next().await {
        let frame = frame.map_err(docker_error)?;
        if bytes.len() + frame.as_ref().len() > 262144 {
            return Err(ApiError::Conflict);
        }
        bytes.extend_from_slice(frame.as_ref());
    }
    if docker
        .inspect_exec(&created.id)
        .await
        .map_err(docker_error)?
        .exit_code
        != Some(0)
    {
        return Err(ApiError::Conflict);
    }
    String::from_utf8(bytes).map_err(|_| ApiError::Internal)
}
async fn sql(
    docker: &Docker,
    store: &Store,
    db: &Owned,
    password: &str,
    statement: String,
) -> Result<String, ApiError> {
    verify(docker, db, store).await?;
    exec(
        docker,
        &db.docker_id,
        vec![
            "mariadb".into(),
            "--protocol=socket".into(),
            "--user=root".into(),
            "--batch".into(),
            "--skip-column-names".into(),
        ],
        vec![format!("MYSQL_PWD={password}")],
        Some(format!("{statement}\nquit\n")),
    )
    .await
}
pub(crate) async fn attach_shared(
    docker: &Docker,
    store: &Store,
    network: &Owned,
    container: &Owned,
) -> Result<(), ApiError> {
    let n = verify(docker, network, store).await?;
    let c = verify(docker, container, store).await?;
    let name = n["Name"].as_str().ok_or(ApiError::Internal)?;
    if c["NetworkSettings"]["Networks"].get(name).is_none() {
        docker
            .connect_network(
                &network.docker_id,
                model(json!({"Container":container.docker_id}))?,
            )
            .await
            .map_err(docker_error)?;
    }
    Ok(())
}
fn environment(spec: &WebsiteSpec, site: &str) -> BTreeMap<String, String> {
    let (db, user) = database_names(site);
    let mut env = BTreeMap::from([
        (
            "WORDPRESS_DB_HOST".into(),
            format!(
                "{}:3306",
                spec.managed_database
                    .as_ref()
                    .map(crate::database_websites::hostname)
                    .unwrap_or_else(|| label_name(&spec.server_id, "database"))
            ),
        ),
        ("WORDPRESS_DB_NAME".into(), db),
        ("WP_CLI_CACHE_DIR".into(), "/tmp/wp-cli-cache".into()),
        ("WORDPRESS_DB_USER".into(), user),
        (
            "WORDPRESS_DB_PASSWORD".into(),
            spec.secrets.database_password.clone(),
        ),
        (
            "WORDPRESS_CONFIG_EXTRA".into(),
            "define('DISALLOW_FILE_EDIT', true);".into(),
        ),
    ]);
    for (k, v) in &spec.secrets.salts {
        env.insert(format!("WORDPRESS_{k}"), v.clone());
    }
    env
}
fn php_ini(runtime: &Runtime) -> String {
    let p = &runtime.php;
    format!(
        "memory_limit={}M\nupload_max_filesize={}M\npost_max_size={}M\nmax_execution_time={}\nopcache.enable={}\nlog_errors=On\nerror_log=/proc/self/fd/2\ndisplay_errors=Off\n",
        p.memory_mib,
        p.upload_mib,
        p.upload_mib,
        p.execution_seconds,
        u8::from(p.opcache)
    )
}
fn http_port() -> Result<u16, ApiError> {
    std::env::var("SYSCRAFT_HOSTING_HTTP_PORT")
        .unwrap_or_else(|_| "8080".into())
        .parse::<u16>()
        .ok()
        .filter(|p| *p > 0)
        .ok_or(ApiError::Validation)
}
async fn wp(
    docker: &Docker,
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
    args: Vec<String>,
    stdin: Option<String>,
) -> Result<String, ApiError> {
    let files = own(store, &component(&op.resource_id, "files"), "volume").await?;
    verify(docker, &files, store).await?;
    let network = own(store, &component(&op.resource_id, "network"), "network").await?;
    verify(docker, &network, store).await?;
    let helper = resource(
        store,
        op,
        &op.resource_id,
        "cli",
        Action::ContainerCreate {
            config: Box::new({
                let mut c = config(
                    label_name(&op.resource_id, "cli"),
                    wordpress_cli_image(&spec.runtime.php.version),
                    environment(spec, &op.resource_id),
                    vec![Mount {
                        resource_id: files.resource_id,
                        destination: "/var/www/html".into(),
                        read_only: false,
                    }],
                    vec![network.resource_id],
                    256,
                    0.5,
                );
                c.command = vec!["sleep".into(), "infinity".into()];
                c.restart_policy = "no".into();
                c
            }),
        },
    )
    .await?;
    // The trusted template pins UID/GID 33 to match the Apache files volume.
    start(docker, store, &helper).await?;
    let mut argv = vec![
        "wp".into(),
        "--path=/var/www/html".into(),
        "--skip-plugins".into(),
        "--skip-themes".into(),
        "--no-color".into(),
    ];
    argv.extend(args);
    exec(docker, &helper.docker_id, argv, vec![], stdin).await
}
fn origin(host: &str, port: u16, https: bool) -> String {
    if https {
        format!("https://{host}")
    } else {
        format!("http://{host}:{port}")
    }
}

fn readiness_probe(server: &str, host: &str, port: u16, https: bool, preflight: bool) -> String {
    let proxy = label_name(server, "proxy");
    if https {
        let status = if preflight { "[23][0-9]{2}" } else { "200" };
        // Verify the public hostname and trust chain while connecting directly to the managed proxy.
        return format!(
            r#"$c=stream_context_create(['ssl'=>['peer_name'=>'{host}','verify_peer'=>true,'verify_peer_name'=>true]]);$s=@stream_socket_client('tls://{proxy}:8443',$errno,$errstr,3,STREAM_CLIENT_CONNECT,$c);if(!$s)exit(1);stream_set_timeout($s,3);fwrite($s,"GET / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");exit(preg_match('/^HTTP\/\S+ {status} /',fgets($s)?:'')?0:1);"#
        );
    }
    format!(
        r#"$c=stream_context_create(['http'=>['header'=>['Host: {host}:{port}'],'timeout'=>3,'follow_location'=>0,'ignore_errors'=>true]]);@file_get_contents('http://{proxy}:8080/',false,$c);exit(isset($http_response_header[0])&&str_contains($http_response_header[0],' 200 ')?0:1);"#
    )
}

async fn change_wordpress_origin(
    docker: &Docker,
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
    old_origin: &str,
    new_host: &str,
    target: (u16, bool),
) -> Result<(), ApiError> {
    let app = own(store, &component(&op.resource_id, "wordpress"), "container").await?;
    let actual = verify(docker, &app, store).await?;
    if actual["State"]["Running"] != true {
        return Err(ApiError::Conflict);
    }
    let (port, https) = target;
    let old = url::Url::parse(old_origin).map_err(|_| ApiError::Validation)?;
    let new = origin(new_host, port, https);
    if https {
        exec(
            docker,
            &app.docker_id,
            vec![
                "php".into(),
                "-r".into(),
                readiness_probe(&spec.server_id, new_host, port, true, true),
            ],
            vec![],
            None,
        )
        .await?;
    }
    let keys = ["home", "siteurl"];
    let mut originals = Vec::new();
    for key in keys {
        let value = wp(
            docker,
            store,
            op,
            spec,
            vec!["option".into(), "get".into(), key.into()],
            None,
        )
        .await?;
        if url::Url::parse(value.trim()).ok().as_ref() != Some(&old) {
            return Err(ApiError::Conflict);
        }
        originals.push(value.trim().to_owned());
    }
    let set_option = |key: &str, value: &str| {
        wp(
            docker,
            store,
            op,
            spec,
            vec!["option".into(), "update".into(), key.into(), value.into()],
            None,
        )
    };
    let result = async {
        for key in keys {
            set_option(key, &new).await?;
        }
        for key in keys {
            let value = wp(
                docker,
                store,
                op,
                spec,
                vec!["option".into(), "get".into(), key.into()],
                None,
            )
            .await?;
            if value.trim() != new {
                return Err(ApiError::Conflict);
            }
        }
        let probe = readiness_probe(&spec.server_id, new_host, port, https, false);
        exec(
            docker,
            &app.docker_id,
            vec!["php".into(), "-r".into(), probe],
            vec![],
            None,
        )
        .await?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let mut restored = true;
        for (key, original) in keys.into_iter().zip(&originals) {
            restored &= set_option(key, original).await.is_ok();
            restored &= wp(
                docker,
                store,
                op,
                spec,
                vec!["option".into(), "get".into(), key.into()],
                None,
            )
            .await
            .is_ok_and(|value| value.trim() == original);
        }
        return Err(if restored {
            ApiError::Conflict
        } else {
            ApiError::Internal
        });
    }
    Ok(())
}
fn wordpress_arguments(command: &str, slug: Option<&str>) -> Result<Option<Vec<String>>, ApiError> {
    let args = match command {
        "info" => None,
        "core_check" => Some(vec!["core", "check-update", "--format=json"]),
        "core_update" => Some(vec!["core", "update", "--minor"]),
        "plugins_update" => Some(vec!["plugin", "update", "--all"]),
        "themes_update" => Some(vec!["theme", "update", "--all"]),
        "plugin_activate" => Some(vec!["plugin", "activate"]),
        "plugin_deactivate" => Some(vec!["plugin", "deactivate"]),
        "plugin_update" => Some(vec!["plugin", "update"]),
        "theme_activate" => Some(vec!["theme", "activate"]),
        "theme_update" => Some(vec!["theme", "update"]),
        _ => return Err(ApiError::Validation),
    };
    let targeted = [
        "plugin_activate",
        "plugin_deactivate",
        "plugin_update",
        "theme_activate",
        "theme_update",
    ]
    .contains(&command);
    if !targeted && slug.is_some() {
        return Err(ApiError::Validation);
    }
    let mut args = args.map(|values| values.into_iter().map(String::from).collect::<Vec<_>>());
    if targeted {
        let slug = slug
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 100
                    && !s.starts_with('-')
                    && s.bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
            .ok_or(ApiError::Validation)?;
        args.as_mut().ok_or(ApiError::Internal)?.push(slug.into());
    }
    Ok(args)
}
fn safe_text(value: &str, spec: &WebsiteSpec, limit: usize) -> String {
    let mut text = value.to_owned();
    for secret in std::iter::once(&spec.database_root_password)
        .chain([
            &spec.secrets.database_password,
            &spec.secrets.admin_password,
        ])
        .chain(spec.secrets.salts.values())
    {
        if !secret.is_empty() {
            text = text.replace(secret, "[REDACTED]");
        }
    }
    text.chars().take(limit).collect()
}
async fn inventory(
    docker: &Docker,
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
) -> Result<Value, ApiError> {
    let version = wp(
        docker,
        store,
        op,
        spec,
        vec!["core".into(), "version".into()],
        None,
    )
    .await?;
    let mut out = json!({"version":safe_text(version.trim(),spec,32)});
    for kind in ["plugin", "theme"] {
        let raw = wp(
            docker,
            store,
            op,
            spec,
            vec![
                kind.into(),
                "list".into(),
                "--format=json".into(),
                "--fields=name,status,version,update,update_version".into(),
            ],
            None,
        )
        .await?;
        let rows: Vec<Value> = serde_json::from_str(&raw).map_err(|_| ApiError::Conflict)?;
        out[format!("{kind}s")] = json!(
            rows.into_iter()
                .take(200)
                .map(|row| {
                    let mut clean = serde_json::Map::new();
                    for key in ["name", "status", "version", "update", "update_version"] {
                        clean.insert(
                            key.into(),
                            json!(
                                row[key]
                                    .as_str()
                                    .unwrap_or_default()
                                    .chars()
                                    .take(100)
                                    .collect::<String>()
                            ),
                        );
                    }
                    Value::Object(clean)
                })
                .collect::<Vec<_>>()
        );
    }
    Ok(out)
}

async fn wordpress_overwrite_target(
    store: &Store,
    server: &str,
    id: &str,
) -> Result<WebsiteRecord, ApiError> {
    let journal = store.journal.lock().await;
    let site = journal
        .websites
        .get(id)
        .cloned()
        .ok_or(ApiError::NotFound)?;
    if site.server_id != server
        || site.runtime.r#type != "wordpress"
        || site.deleted
        || site.restore_pending
        || site.desired != "running"
        || site.hostnames.is_empty()
        || journal
            .websites
            .values()
            .any(|other| !other.deleted && other.recovery_backend.as_deref() == Some(id))
    {
        return Err(ApiError::Conflict);
    }
    drop(journal);
    let backend = site.recovery_backend.as_deref().unwrap_or(id);
    let app = own(store, &component(backend, "wordpress"), "container").await?;
    if app.project_id != backend
        || verify(&connect()?, &app, store).await?["State"]["Running"] != true
    {
        return Err(ApiError::Conflict);
    }
    Ok(site)
}

async fn activate_wordpress_restore(
    docker: &Docker,
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
    target: &str,
    port: u16,
) -> Result<(), ApiError> {
    let live = wordpress_overwrite_target(store, &spec.server_id, target).await?;
    let host = &live.hostnames[0];
    let canonical = origin(host, port, live.primary_https);
    let staging_origin = origin(&spec.hostnames[0], port, false);
    wp(
        docker,
        store,
        op,
        spec,
        vec![
            "search-replace".into(),
            staging_origin,
            canonical.clone(),
            "--skip-columns=guid".into(),
        ],
        None,
    )
    .await?;
    for option in ["home", "siteurl"] {
        let value = wp(
            docker,
            store,
            op,
            spec,
            vec!["option".into(), "get".into(), option.into()],
            None,
        )
        .await?;
        if value.trim() != canonical {
            return Err(ApiError::Conflict);
        }
    }
    let old_policy = live.route_policy();
    let mut promoted = old_policy.clone();
    promoted.backend_site = Some(op.resource_id.clone());
    {
        let mut journal = store.journal.lock().await;
        journal
            .backup_recovery
            .entry(op.id.clone())
            .or_default()
            .wordpress_exchange = Some(target.into());
        store.save(&journal).await?;
    }
    let verify = async {
        crate::proxy::edit_website_routes(
            store,
            &spec.server_id,
            target,
            &live.hostnames,
            &promoted,
        )
        .await?;
        let app = own(store, &component(&op.resource_id, "wordpress"), "container").await?;
        exec(
            docker,
            &app.docker_id,
            vec![
                "php".into(),
                "-r".into(),
                readiness_probe(&spec.server_id, host, port, live.primary_https, false),
            ],
            vec![],
            None,
        )
        .await?;
        Ok::<(), ApiError>(())
    }
    .await;
    if let Err(error) = verify {
        crate::proxy::edit_website_routes(
            store,
            &spec.server_id,
            target,
            &live.hostnames,
            &old_policy,
        )
        .await
        .map_err(|_| ApiError::Internal)?;
        return Err(error);
    }
    let mut journal = store.journal.lock().await;
    let current = journal.websites.get_mut(target).ok_or(ApiError::Internal)?;
    let previous = std::mem::replace(&mut current.recovery_backend, promoted.backend_site);
    if let Err(error) = store.save(&journal).await {
        journal
            .websites
            .get_mut(target)
            .ok_or(ApiError::Internal)?
            .recovery_backend = previous;
        return Err(error);
    }
    Ok(())
}

async fn run_wordpress_task(
    docker: &bollard::Docker,
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
) -> Result<(), ApiError> {
    let c = spec
        .wordpress_command
        .as_deref()
        .ok_or(ApiError::Validation)?;
    if let Some(args) = wordpress_arguments(c, spec.slug.as_deref())? {
        let output = wp(docker, store, op, spec, args, None).await?;
        if c == "core_check" {
            let rows: Vec<Value> = serde_json::from_str(&output).map_err(|_| ApiError::Conflict)?;
            let versions = rows
                .iter()
                .filter_map(|row| row["version"].as_str())
                .map(|v| safe_text(v, spec, 32))
                .take(50)
                .collect::<Vec<_>>();
            let mut j = store.journal.lock().await;
            let site = j
                .websites
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?;
            let info = site.wordpress.get_or_insert_with(|| json!({}));
            info["core_updates"] = json!(versions);
            store.save(&j).await?;
        }
    }
    if c == "core_update" {
        wp(
            docker,
            store,
            op,
            spec,
            vec!["core".into(), "update-db".into()],
            None,
        )
        .await?;
    }
    Ok(())
}

pub async fn execute(store: &Store, op: &Operation, spec: &WebsiteSpec) -> Result<(), ApiError> {
    spec.validate(op)?;
    let overwrite_site = spec
        .restore
        .as_ref()
        .and_then(|source| source.overwrite_site_id.as_deref());
    let restored = if let Some(source) = &spec.restore {
        if store
            .journal
            .lock()
            .await
            .websites
            .contains_key(&op.resource_id)
        {
            return Err(ApiError::Conflict);
        }
        if let Some(target) = overwrite_site {
            wordpress_overwrite_target(store, &spec.server_id, target).await?;
        }
        Some(Box::pin(source.prepare(store, op, spec)).await?)
    } else {
        None
    };
    let routing_http_port = crate::proxy::http_port(store, &spec.server_id, http_port()?).await?;
    let socket =
        std::env::var("SYSCRAFT_DOCKER_SOCKET").unwrap_or_else(|_| "/var/run/docker.sock".into());
    if !std::path::Path::new(&socket).is_absolute() {
        return Err(ApiError::DockerUnavailable);
    }
    let docker = Docker::connect_with_socket(&socket, 190, bollard::API_DEFAULT_VERSION)
        .map_err(|_| ApiError::DockerUnavailable)?;
    {
        let mut j = store.journal.lock().await;
        if j.websites.iter().any(|(id, record)| {
            id != &op.resource_id
                && !record.deleted
                && record.hostnames.iter().any(|h| spec.hostnames.contains(h))
        }) {
            return Err(ApiError::Conflict);
        }
        if (spec.command == "delete"
            || matches!(
                spec.domain_change,
                Some(
                    DomainChange::Promote { .. }
                        | DomainChange::UseHttps { .. }
                        | DomainChange::UseHttp { .. }
                )
            ))
            && j.websites.values().any(|site| {
                !site.deleted
                    && site
                        .redirect_destinations
                        .values()
                        .any(|destination| destination.website_id == op.resource_id)
            })
        {
            return Err(ApiError::Conflict);
        }
        if spec.command == "delete"
            && j.websites.values().any(|site| {
                !site.deleted && site.recovery_backend.as_deref() == Some(&op.resource_id)
            })
        {
            return Err(ApiError::Conflict);
        }
        if let Some(record) = j.websites.get(&op.resource_id) {
            if record.restore_pending && spec.command != "delete" {
                return Err(ApiError::Conflict);
            }
            if record.runtime != spec.runtime && (spec.command != "configure" || spec.refresh_image)
            {
                return Err(ApiError::Conflict);
            }
            if record.server_id != spec.server_id
                || record.hostnames.first() != spec.hostnames.first()
                || record.hostnames.len() != spec.hostnames.len()
                || record
                    .hostnames
                    .iter()
                    .any(|host| !spec.hostnames.contains(host))
            {
                return Err(ApiError::Forbidden);
            }
        } else if !matches!(spec.command.as_str(), "deploy" | "clone") {
            return Err(ApiError::NotFound);
        } else {
            j.websites.insert(
                op.resource_id.clone(),
                WebsiteRecord {
                    restore_pending: restored.is_some() && spec.command != "clone",
                    recovery_backend: None,
                    deployment: None,
                    managed_database: spec.managed_database.as_ref().map(|b| b.reference()),
                    server_id: spec.server_id.clone(),
                    hostnames: spec.hostnames.clone(),
                    tls_hosts: Default::default(),
                    redirects: Default::default(),
                    redirect_destinations: Default::default(),
                    primary_https: false,
                    route_protection: spec
                        .route_protection
                        .clone()
                        .filter(|protection| !protection.is_empty()),
                    backend_target: None,
                    runtime: spec.runtime.clone(),
                    steps: vec![],
                    desired: "running".into(),
                    wordpress: None,
                    deleted: false,
                    retained_data: true,
                    retained_database: true,
                },
            );
        }
        if let Some(site) = j.websites.get_mut(&op.resource_id) {
            match spec.command.as_str() {
                "stop" => site.desired = "stopped".into(),
                "deploy" | "clone" | "start" | "restart" | "staging_refresh"
                | "staging_promote" => site.desired = "running".into(),
                "delete" => site.desired = "deleted".into(),
                _ => {}
            }
            if matches!(
                spec.command.as_str(),
                "configure" | "staging_refresh" | "staging_protect"
            ) && let Some(protection) = &spec.route_protection
            {
                site.route_protection = if protection.is_empty() {
                    None
                } else {
                    Some(protection.clone())
                };
            }
        }
        store.save(&j).await?;
    }
    if let Some(change) = &spec.domain_change {
        let (hosts, old_policy) = {
            let journal = store.journal.lock().await;
            let site = journal
                .websites
                .get(&op.resource_id)
                .ok_or(ApiError::NotFound)?;
            if site.deleted {
                return Err(ApiError::NotFound);
            }
            let hosts = change.apply(&site.hostnames)?;
            if journal.websites.iter().any(|(id, other)| {
                id != &op.resource_id
                    && !other.deleted
                    && other.hostnames.iter().any(|host| hosts.contains(host))
            }) {
                return Err(ApiError::Conflict);
            }
            (hosts, site.route_policy())
        };
        let mut policy = old_policy.clone();
        match change {
            DomainChange::RequestCertificate { hostname } => {
                if !crate::proxy::eligible_acme_hostname(hostname)
                    || !policy.tls_hosts.insert(hostname.clone())
                {
                    return Err(ApiError::Validation);
                }
            }
            DomainChange::DisableTls { hostname } => {
                if !policy.tls_hosts.remove(hostname) {
                    return Err(ApiError::Validation);
                }
            }
            DomainChange::Remove { hostname } => {
                policy.tls_hosts.remove(hostname);
                policy.redirects.remove(hostname);
                policy.redirect_destinations.remove(hostname);
            }
            DomainChange::SetRedirect {
                hostname,
                permanent,
            } => {
                policy.redirects.insert(hostname.clone(), *permanent);
                policy.redirect_destinations.remove(hostname);
            }
            DomainChange::SetCrossSiteRedirect {
                hostname,
                target_website_id,
                permanent,
            } => {
                let journal = store.journal.lock().await;
                let target = journal
                    .websites
                    .get(target_website_id)
                    .ok_or(ApiError::NotFound)?;
                if target_website_id == &op.resource_id
                    || target.server_id != spec.server_id
                    || target.deleted
                    || target.desired != "running"
                {
                    return Err(ApiError::Validation);
                }
                let primary = target
                    .hostnames
                    .first()
                    .filter(|name| crate::hosting::hostname(name))
                    .ok_or(ApiError::Conflict)?;
                policy.redirects.insert(hostname.clone(), *permanent);
                policy.redirect_destinations.insert(
                    hostname.clone(),
                    RedirectDestination {
                        website_id: target_website_id.clone(),
                        hostname: primary.clone(),
                        https: target.primary_https,
                    },
                );
            }
            DomainChange::ClearRedirect { hostname } | DomainChange::Promote { hostname, .. } => {
                policy.redirects.remove(hostname);
                policy.redirect_destinations.remove(hostname);
            }
            DomainChange::UseHttps { .. } if !policy.primary_https => policy.primary_https = true,
            DomainChange::UseHttp { .. } if policy.primary_https => policy.primary_https = false,
            DomainChange::UseHttp { .. } | DomainChange::UseHttps { .. } => {
                return Err(ApiError::Validation);
            }
            _ => {}
        }

        if policy.primary_https && !policy.tls_hosts.contains(&hosts[0]) {
            return Err(ApiError::Validation);
        }
        let scheme_changed = old_policy.primary_https != policy.primary_https;
        let origin_changed = scheme_changed || matches!(change, DomainChange::Promote { .. });
        let old_origin = origin(
            &spec.hostnames[0],
            routing_http_port,
            old_policy.primary_https,
        );
        let new_origin = origin(&hosts[0], routing_http_port, policy.primary_https);
        let target_https = policy.primary_https;
        if origin_changed {
            // Let both entry points reach WordPress during the canonical origin change.
            policy.primary_https = false;
        }
        crate::proxy::edit_website_routes(store, &spec.server_id, &op.resource_id, &hosts, &policy)
            .await?;
        if origin_changed && spec.runtime.r#type == "wordpress" {
            let changed = change_wordpress_origin(
                &docker,
                store,
                op,
                spec,
                &old_origin,
                &hosts[0],
                (routing_http_port, target_https),
            )
            .await;
            policy.primary_https = target_https;
            let origin_updated = changed.is_ok();
            let redirect_old_primary = if let DomainChange::Promote { permanent, .. } = change {
                *permanent
            } else {
                None
            };
            if let Some(permanent) = redirect_old_primary {
                policy
                    .redirects
                    .insert(spec.hostnames[0].clone(), permanent);
            }
            let outcome = if spec.runtime.r#type != "wordpress"
                || (origin_updated && (target_https || redirect_old_primary.is_some()))
            {
                crate::proxy::edit_website_routes(
                    store,
                    &spec.server_id,
                    &op.resource_id,
                    &hosts,
                    &policy,
                )
                .await
            } else {
                changed
            };
            if let Err(error) = outcome {
                if origin_updated {
                    let mut rollback = old_policy.clone();
                    rollback.primary_https = false;
                    crate::proxy::edit_website_routes(
                        store,
                        &spec.server_id,
                        &op.resource_id,
                        &spec.hostnames,
                        &rollback,
                    )
                    .await
                    .map_err(|_| ApiError::Internal)?;
                    change_wordpress_origin(
                        &docker,
                        store,
                        op,
                        spec,
                        &new_origin,
                        &spec.hostnames[0],
                        (routing_http_port, old_policy.primary_https),
                    )
                    .await
                    .map_err(|_| ApiError::Internal)?;
                }
                crate::proxy::edit_website_routes(
                    store,
                    &spec.server_id,
                    &op.resource_id,
                    &spec.hostnames,
                    &old_policy,
                )
                .await
                .map_err(|_| ApiError::Internal)?;
                return Err(error);
            }
        }
        let mut journal = store.journal.lock().await;
        let site = journal
            .websites
            .get_mut(&op.resource_id)
            .ok_or(ApiError::Internal)?;
        let previous = std::mem::replace(&mut site.hostnames, hosts);
        let previous_tls = std::mem::replace(&mut site.tls_hosts, policy.tls_hosts);
        let previous_redirects = std::mem::replace(&mut site.redirects, policy.redirects);
        let previous_destinations = std::mem::replace(
            &mut site.redirect_destinations,
            policy.redirect_destinations,
        );
        let previous_https = std::mem::replace(&mut site.primary_https, policy.primary_https);
        if store.save(&journal).await.is_err() {
            let site = journal
                .websites
                .get_mut(&op.resource_id)
                .ok_or(ApiError::Internal)?;
            site.hostnames = previous;
            site.tls_hosts = previous_tls;
            site.redirects = previous_redirects;
            site.redirect_destinations = previous_destinations;
            site.primary_https = previous_https;
            return Err(ApiError::Internal);
        }
        return Ok(());
    }
    if spec.runtime.r#type == "default-nginx" {
        return execute_default_nginx(store, op, spec, &docker, routing_http_port).await;
    }
    if matches!(spec.runtime.r#type.as_str(), "git-static" | "git-docker") {
        return crate::git_deploy::lifecycle(store, op, spec).await;
    }
    if spec.runtime.r#type != "wordpress" {
        return crate::github::execute(store, op, spec).await;
    }
    if matches!(spec.command.as_str(), "deploy" | "clone") {
        let shared = &spec.server_id;
        let base = resource(
            store,
            op,
            shared,
            "network",
            Action::NetworkCreate {
                name: label_name(shared, "hosting"),
            },
        )
        .await?;
        let db = if let Some(binding) = &spec.managed_database {
            crate::database_websites::prepare(store, op, binding, &spec.secrets.database_password)
                .await?
        } else {
            let dbvol = resource(
                store,
                op,
                shared,
                "database-files",
                Action::VolumeCreate {
                    name: label_name(shared, "database-files"),
                },
            )
            .await?;
            let db = resource(
                store,
                op,
                shared,
                "database",
                Action::ContainerCreate {
                    config: Box::new(config(
                        label_name(shared, "database"),
                        "mariadb:11.8".into(),
                        BTreeMap::from([(
                            "MARIADB_ROOT_PASSWORD".into(),
                            spec.database_root_password.clone(),
                        )]),
                        vec![Mount {
                            resource_id: dbvol.resource_id,
                            destination: "/var/lib/mysql".into(),
                            read_only: false,
                        }],
                        vec![base.resource_id.clone()],
                        512,
                        1.,
                    )),
                },
            )
            .await?;
            start(&docker, store, &db).await?;
            db
        };
        step(store, op, "shared_database").await?;
        let proxy = crate::proxy::ensure(
            store,
            op,
            shared,
            &crate::proxy::Settings {
                http_port: routing_http_port,
                https_port: std::env::var("SYSCRAFT_HOSTING_HTTPS_PORT")
                    .unwrap_or_else(|_| "8443".into())
                    .parse()
                    .map_err(|_| ApiError::Validation)?,
                access_logs: false,
                acme: None,
            },
        )
        .await?;
        step(store, op, "shared_http_proxy").await?;
        let network = resource(
            store,
            op,
            &op.resource_id,
            "network",
            Action::NetworkCreate {
                name: label_name(&op.resource_id, "network"),
            },
        )
        .await?;
        let files = resource(
            store,
            op,
            &op.resource_id,
            "files",
            Action::VolumeCreate {
                name: label_name(&op.resource_id, "files"),
            },
        )
        .await?;
        attach_shared(&docker, store, &network, &db).await?;
        attach_shared(&docker, store, &network, &proxy).await?;
        step(store, op, "private_storage_network").await?;
        let (database, user) = database_names(&op.resource_id);
        if spec.managed_database.is_none() {
            let metadata = "CREATE DATABASE IF NOT EXISTS syscraft_hosting; CREATE TABLE IF NOT EXISTS syscraft_hosting.websites (id CHAR(36) PRIMARY KEY, db_name VARCHAR(64) UNIQUE, user_name VARCHAR(32) UNIQUE);";
            let mut ready = false;
            for _ in 0..60 {
                if sql(
                    &docker,
                    store,
                    &db,
                    &spec.database_root_password,
                    "SELECT @@skip_networking;".into(),
                )
                .await
                .is_ok_and(|value| value.trim() == "0")
                {
                    ready = true;
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            if !ready {
                return Err(ApiError::DockerUnavailable);
            }
            sql(
                &docker,
                store,
                &db,
                &spec.database_root_password,
                metadata.into(),
            )
            .await?;
            let proof = sql(
            &docker,
            store,
            &db,
            &spec.database_root_password,
            format!(
                "SELECT CONCAT(db_name,':',user_name) FROM syscraft_hosting.websites WHERE id='{}';",
                op.resource_id
            ),
        )
        .await?;
            if proof.trim().is_empty() {
                let existing=sql(&docker,store,&db,&spec.database_root_password,format!("SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='{database}'; SELECT COUNT(*) FROM mysql.user WHERE User='{user}';")).await?;
                if existing.lines().any(|line| line.trim() != "0") {
                    return Err(ApiError::Forbidden);
                }
                sql(
                    &docker,
                    store,
                    &db,
                    &spec.database_root_password,
                    format!(
                        "INSERT INTO syscraft_hosting.websites VALUES ('{}','{database}','{user}');",
                        op.resource_id
                    ),
                )
                .await?;
            } else if proof.trim() != format!("{database}:{user}") {
                return Err(ApiError::Forbidden);
            }
            sql(&docker,store,&db,&spec.database_root_password,format!("CREATE DATABASE IF NOT EXISTS `{database}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER IF NOT EXISTS '{user}'@'%' IDENTIFIED BY '{}'; GRANT ALL PRIVILEGES ON `{database}`.* TO '{user}'@'%';",spec.secrets.database_password)).await?;
        }
        step(store, op, "website_database_user").await?;
        let app = resource(
            store,
            op,
            &op.resource_id,
            "wordpress",
            Action::ContainerCreate {
                config: Box::new({
                    let mut c = config(
                        label_name(&op.resource_id, "wordpress"),
                        wordpress_image(&spec.runtime.php.version),
                        environment(spec, &op.resource_id),
                        vec![Mount {
                            resource_id: files.resource_id,
                            destination: "/var/www/html".into(),
                            read_only: false,
                        }],
                        vec![network.resource_id],
                        spec.runtime.memory_mib,
                        spec.runtime.cpu_cores,
                    );
                    c.restart_policy = spec.runtime.restart_policy.clone();
 c.healthcheck=vec!["php".into(),"-r".into(),format!("$c=stream_context_create(['http'=>['header'=>['Host: {}:{}'],'timeout'=>2,'follow_location'=>0,'ignore_errors'=>true]]);@file_get_contents('http://127.0.0.1/',false,$c);exit(isset($http_response_header[0])&&preg_match('/^HTTP\\/\\S+ [23][0-9][0-9]/',$http_response_header[0])?0:1);",spec.hostnames[0],routing_http_port)];
                    c
                }),
            },
        )
        .await?;
        upload(
            &docker,
            &app.docker_id,
            "/usr/local/etc/php/conf.d",
            "zz-syscraft.ini",
            php_ini(&spec.runtime).as_bytes(),
        )
        .await?;
        start(&docker, store, &app).await?;
        step(store, op, "wordpress_runtime").await?;
        // The image populates the persistent files during entrypoint initialization.
        let mut ready = false;
        for _ in 0..60 {
            if wp(
                &docker,
                store,
                op,
                spec,
                vec!["config".into(), "path".into()],
                None,
            )
            .await
            .is_ok()
            {
                ready = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        if !ready {
            return Err(ApiError::Conflict);
        }
        if let Some((session, directory)) = &restored {
            Box::pin(crate::backup::adapters::populate_wordpress(
                store, op, spec, session, directory, &app,
            ))
            .await?;
            sync_wordpress_urls(
                &docker,
                store,
                op,
                spec,
                &app,
                routing_http_port,
                None,
                false,
            )
            .await?;
            step(store, op, "wordpress_restore_verified").await?;
        } else if let Some(transfer) = &spec.clone_source {
            let dummy_db = crate::backup::adapters::DatabaseSource {
                instance_id: String::new(),
                database_id: String::new(),
                admin_password: crate::backup::models::Secret(String::new()),
            };
            let source_db = transfer
                .source_managed_database
                .as_ref()
                .unwrap_or(&dummy_db);
            Box::pin(crate::backup::adapters::transfer_wordpress_state(
                store,
                op,
                &transfer.source_website_id,
                source_db,
                &op.resource_id,
                spec.managed_database.as_ref(),
                &spec.secrets.database_password,
                &app,
                transfer.copy_files,
                transfer.copy_database,
            ))
            .await?;
            sync_wordpress_urls(
                &docker,
                store,
                op,
                spec,
                &app,
                routing_http_port,
                transfer.source_primary_url.as_deref(),
                false,
            )
            .await?;
            step(store, op, "wordpress_clone_verified").await?;
        } else if wp(
            &docker,
            store,
            op,
            spec,
            vec!["core".into(), "is-installed".into()],
            None,
        )
        .await
        .is_err()
        {
            wp(
                &docker,
                store,
                op,
                spec,
                vec![
                    "core".into(),
                    "install".into(),
                    format!("--url=http://{}:{}", spec.hostnames[0], routing_http_port),
                    format!("--title={}", spec.title),
                    format!("--admin_user={}", spec.secrets.admin_username),
                    format!("--admin_email={}", spec.secrets.admin_email),
                    "--skip-email".into(),
                    "--prompt=admin_password".into(),
                ],
                Some(format!("{}\n", spec.secrets.admin_password)),
            )
            .await?;
        }
        if restored.is_none() && spec.clone_source.is_none() && spec.secrets.language != "en_US" {
            wp(
                &docker,
                store,
                op,
                spec,
                vec![
                    "language".into(),
                    "core".into(),
                    "install".into(),
                    spec.secrets.language.clone(),
                    "--activate".into(),
                ],
                None,
            )
            .await?;
        }
        apply_staging_safety(&docker, &app, spec.staging_safety.as_ref()).await?;
        step(store, op, "wordpress_installation").await?;
        if restored.is_some() {
            crate::backup::adapters::cleanup_wordpress_restore(store, op).await?;
        }
        crate::proxy::apply_website(store, shared, &op.resource_id, &spec.hostnames).await?;
        step(store, op, "hostname_route").await?;
    } else if matches!(spec.command.as_str(), "staging_refresh" | "staging_promote") {
        let shared = &spec.server_id;
        let transfer = spec.clone_source.as_ref().ok_or(ApiError::Validation)?;
        let app = own(store, &component(&op.resource_id, "wordpress"), "container").await?;
        if verify(&docker, &app, store).await?["State"]["Running"] != true {
            start(&docker, store, &app).await?;
        }
        let dummy_db = crate::backup::adapters::DatabaseSource {
            instance_id: String::new(),
            database_id: String::new(),
            admin_password: crate::backup::models::Secret(String::new()),
        };
        let source_db = transfer
            .source_managed_database
            .as_ref()
            .unwrap_or(&dummy_db);
        Box::pin(crate::backup::adapters::transfer_wordpress_state(
            store,
            op,
            &transfer.source_website_id,
            source_db,
            &op.resource_id,
            spec.managed_database.as_ref(),
            &spec.secrets.database_password,
            &app,
            transfer.copy_files,
            transfer.copy_database,
        ))
        .await?;
        if spec.command == "staging_promote" {
            let _ = exec(
                &docker,
                &app.docker_id,
                vec![
                    "rm".into(),
                    "-f".into(),
                    "/var/www/html/wp-content/mu-plugins/syscraft-staging-safety.php".into(),
                ],
                vec![],
                None,
            )
            .await;
        }
        let primary_https = store
            .journal
            .lock()
            .await
            .websites
            .get(&op.resource_id)
            .map(|site| site.primary_https)
            .unwrap_or(false);
        sync_wordpress_urls(
            &docker,
            store,
            op,
            spec,
            &app,
            routing_http_port,
            transfer.source_primary_url.as_deref(),
            primary_https,
        )
        .await?;
        if spec.command == "staging_refresh" {
            apply_staging_safety(&docker, &app, spec.staging_safety.as_ref()).await?;
            crate::proxy::apply_website(store, shared, &op.resource_id, &spec.hostnames).await?;
            step(store, op, "staging_refresh_verified").await?;
        } else {
            crate::proxy::apply_website(store, shared, &op.resource_id, &spec.hostnames).await?;
            step(store, op, "staging_promote_verified").await?;
        }
    } else if spec.command == "staging_protect" {
        let shared = &spec.server_id;
        let app = own(store, &component(&op.resource_id, "wordpress"), "container").await?;
        let inspected = verify(&docker, &app, store).await?;
        if inspected["State"]["Running"] == true && spec.staging_safety.is_some() {
            apply_staging_safety(&docker, &app, spec.staging_safety.as_ref()).await?;
        }
        crate::proxy::apply_website(store, shared, &op.resource_id, &spec.hostnames).await?;
        step(store, op, "staging_protection_applied").await?;
    } else if spec.command == "wordpress" {
        let app = own(store, &component(&op.resource_id, "wordpress"), "container").await?;
        verify(&docker, &app, store).await?;
        run_wordpress_task(&docker, store, op, spec).await?;
    } else if spec.command == "configure" {
        // Explicit recreation with a stable files volume. Downtime is acknowledged by the caller.
        let app = store
            .journal
            .lock()
            .await
            .resources
            .get(&component(&op.resource_id, "wordpress"))
            .cloned();
        if app.is_none() {
            let j = store.journal.lock().await;
            let site = j.websites.get(&op.resource_id).ok_or(ApiError::Forbidden)?;
            if site.runtime != spec.runtime
                || !site
                    .steps
                    .iter()
                    .any(|s| s == "runtime_recreation_prepared")
            {
                return Err(ApiError::Forbidden);
            }
        }

        let files = own(store, &component(&op.resource_id, "files"), "volume").await?;
        let network = own(store, &component(&op.resource_id, "network"), "network").await?;
        verify(&docker, &files, store).await?;
        verify(&docker, &network, store).await?;
        let running_image = if let Some(app) = &app {
            let actual = verify(&docker, app, store).await?;
            let mounts = actual["Mounts"].as_array().ok_or(ApiError::Forbidden)?;
            if !mounts
                .iter()
                .any(|m| m["Name"] == files.docker_id && m["Destination"] == "/var/www/html")
            {
                return Err(ApiError::Forbidden);
            }
            Some(
                actual["Image"]
                    .as_str()
                    .ok_or(ApiError::Forbidden)?
                    .to_owned(),
            )
        } else {
            None
        };
        // Pull before stopping the working runtime; download failures do not cause downtime.
        let image = wordpress_image(&spec.runtime.php.version);
        let recreate = if spec.refresh_image {
            let (pulled_id, _) = crate::mutations::pull(&docker, &image, &None).await?;
            let changed = running_image.as_deref() != Some(pulled_id.as_str());
            step(
                store,
                op,
                if changed {
                    "container_image_changed"
                } else {
                    "container_image_current"
                },
            )
            .await?;
            changed
        } else {
            match docker.inspect_image(&image).await {
                Ok(_) => {}
                Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => {
                    crate::mutations::pull(&docker, &image, &None).await?;
                }
                Err(e) => return Err(docker_error(e)),
            }
            true
        };
        if recreate {
            if let Some(app) = app {
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "wordpress",
                        Action::ContainerStop,
                        Some(app.docker_id.clone()),
                    ),
                    false,
                )
                .await?;
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "wordpress",
                        Action::ContainerDelete,
                        Some(app.docker_id.clone()),
                    ),
                    false,
                )
                .await?;
                {
                    let mut j = store.journal.lock().await;
                    j.resources.remove(&app.resource_id);
                    let site = j
                        .websites
                        .get_mut(&op.resource_id)
                        .ok_or(ApiError::Internal)?;
                    site.runtime = spec.runtime.clone();
                    if !site
                        .steps
                        .iter()
                        .any(|s| s == "runtime_recreation_prepared")
                    {
                        site.steps.push("runtime_recreation_prepared".into());
                    }
                    store.save(&j).await?;
                }
            }
            step(store, op, "runtime_recreation_prepared").await?;
            let app = resource(
            store,
            op,
            &op.resource_id,
            "wordpress",
            Action::ContainerCreate {
                config: Box::new({
                    let mut c = config(
                        label_name(&op.resource_id, "wordpress"),
                        image,
                        environment(spec, &op.resource_id),
                        vec![Mount {
                            resource_id: files.resource_id,
                            destination: "/var/www/html".into(),
                            read_only: false,
                        }],
                        vec![network.resource_id],
                        spec.runtime.memory_mib,
                        spec.runtime.cpu_cores,
                    );
                    c.restart_policy = spec.runtime.restart_policy.clone();
 c.healthcheck=vec!["php".into(),"-r".into(),format!("$c=stream_context_create(['http'=>['header'=>['Host: {}:{}'],'timeout'=>2,'follow_location'=>0,'ignore_errors'=>true]]);@file_get_contents('http://127.0.0.1/',false,$c);exit(isset($http_response_header[0])&&preg_match('/^HTTP\\/\\S+ [23][0-9][0-9]/',$http_response_header[0])?0:1);",spec.hostnames[0],routing_http_port)];
                    c
                }),
            },
        )
        .await?;
            upload(
                &docker,
                &app.docker_id,
                "/usr/local/etc/php/conf.d",
                "zz-syscraft.ini",
                php_ini(&spec.runtime).as_bytes(),
            )
            .await?;
            let should_run = store
                .journal
                .lock()
                .await
                .websites
                .get(&op.resource_id)
                .is_some_and(|site| site.desired != "stopped");
            if should_run {
                start(&docker, store, &app).await?;
            }
            // The helper retains environment and PHP image. Recreate it lazily on the next WP-CLI request.
            if let Ok(cli) = own(store, &component(&op.resource_id, "cli"), "container").await {
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "cli",
                        Action::ContainerStop,
                        Some(cli.docker_id.clone()),
                    ),
                    false,
                )
                .await?;
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "cli",
                        Action::ContainerDelete,
                        Some(cli.docker_id.clone()),
                    ),
                    false,
                )
                .await?;
                let mut j = store.journal.lock().await;
                j.resources.remove(&cli.resource_id);
                store.save(&j).await?;
            }
        }
    } else {
        let app = own(store, &component(&op.resource_id, "wordpress"), "container").await;
        if app.is_ok() || spec.command != "delete" {
            let app = app?;
            verify(&docker, &app, store).await?;
            let action = match spec.command.as_str() {
                "start" => Action::ContainerStart,
                "stop" | "delete" => Action::ContainerStop,
                "restart" => Action::ContainerRestart,
                _ => return Err(ApiError::Validation),
            };
            execute_internal(
                store,
                &child(
                    op,
                    &op.resource_id,
                    "wordpress",
                    action,
                    Some(app.docker_id.clone()),
                ),
                false,
            )
            .await?;
        }
        if spec.command == "delete" {
            if let Ok(proxy) = own(store, &component(&spec.server_id, "proxy"), "container").await {
                verify(&docker, &proxy, store).await?;
                upload(
                    &docker,
                    &proxy.docker_id,
                    "/etc/traefik/dynamic",
                    &format!("site-{}.yaml", op.resource_id),
                    b"{}",
                )
                .await?;
            }
            // CLI helper must release the files mount before a requested volume purge.
            for role in ["cli", "wordpress"] {
                if let Ok(c) = own(store, &component(&op.resource_id, role), "container").await {
                    verify(&docker, &c, store).await?;
                    execute_internal(
                        store,
                        &child(
                            op,
                            &op.resource_id,
                            role,
                            Action::ContainerStop,
                            Some(c.docker_id.clone()),
                        ),
                        false,
                    )
                    .await?;
                    execute_internal(
                        store,
                        &child(
                            op,
                            &op.resource_id,
                            role,
                            Action::ContainerDelete,
                            Some(c.docker_id),
                        ),
                        false,
                    )
                    .await?;
                }
            }
            if spec.purge_database {
                let db = own(store, &component(&spec.server_id, "database"), "container").await?;
                let (database, user) = database_names(&op.resource_id);
                let proof=sql(&docker,store,&db,&spec.database_root_password,format!("SELECT CONCAT(db_name,':',user_name) FROM syscraft_hosting.websites WHERE id='{}';",op.resource_id)).await?;
                if proof.trim() != format!("{database}:{user}") {
                    return Err(ApiError::Forbidden);
                }
                sql(&docker,store,&db,&spec.database_root_password,format!("DROP DATABASE `{database}`; DROP USER '{user}'@'%'; DELETE FROM syscraft_hosting.websites WHERE id='{}';",op.resource_id)).await?;
            }
            if spec.purge_data {
                let files = own(store, &component(&op.resource_id, "files"), "volume").await?;
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "files",
                        Action::VolumeDelete,
                        Some(files.docker_id),
                    ),
                    false,
                )
                .await?;
            }
        }
    }
    let (should_run, primary_https) = store
        .journal
        .lock()
        .await
        .websites
        .get(&op.resource_id)
        .map(|site| (site.desired != "stopped", site.primary_https))
        .unwrap_or_default();
    if should_run && ["deploy", "configure", "start", "restart"].contains(&spec.command.as_str()) {
        let app = own(store, &component(&op.resource_id, "wordpress"), "container").await?;
        verify(&docker, &app, store).await?;
        let code = readiness_probe(
            &spec.server_id,
            &spec.hostnames[0],
            routing_http_port,
            primary_https,
            false,
        );
        let mut ready = false;
        for _ in 0..30 {
            if exec(
                &docker,
                &app.docker_id,
                vec!["php".into(), "-r".into(), code.clone()],
                vec![],
                None,
            )
            .await
            .is_ok()
            {
                ready = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        if !ready {
            return Err(ApiError::Conflict);
        }
        step(store, op, "http_readiness").await?;
    }
    let run_refresh_task = spec.refresh_image && spec.wordpress_command.is_some();
    if run_refresh_task {
        run_wordpress_task(&docker, store, op, spec).await?;
    }
    let wordpress = if run_refresh_task || ["deploy", "wordpress"].contains(&spec.command.as_str())
    {
        Some(inventory(&docker, store, op, spec).await?)
    } else {
        None
    };
    {
        let mut j = store.journal.lock().await;
        let site = j
            .websites
            .get_mut(&op.resource_id)
            .ok_or(ApiError::Internal)?;
        if let Some(wp) = wordpress {
            let mut wp = wp;
            if let Some(updates) = site.wordpress.as_ref().and_then(|v| v.get("core_updates")) {
                wp["core_updates"] = updates.clone();
            }
            site.wordpress = Some(wp);
        }
        if restored.is_some() {
            site.restore_pending = false;
        }
        if spec.command == "stop" {
            site.desired = "stopped".into();
        }
        if ["start", "restart", "deploy"].contains(&spec.command.as_str()) {
            site.desired = "running".into();
        }
        if spec.command == "delete" {
            site.deleted = true;
            site.retained_data = !spec.purge_data;
            site.retained_database = !spec.purge_database;
        }
        store.save(&j).await?;
    }
    let mut observed = observe(store, &op.resource_id).await?;
    if let Some(target) = overwrite_site {
        Box::pin(activate_wordpress_restore(
            &docker,
            store,
            op,
            spec,
            target,
            routing_http_port,
        ))
        .await?;
        observed["restored_resource_id"] = json!(target);
    }
    let mut j = store.journal.lock().await;
    if let Some(r) = j.operations.get_mut(&op.id) {
        r.result = Some(observed);
    }
    let checkpoint = if overwrite_site.is_some() {
        j.backup_recovery.remove(&op.id)
    } else {
        None
    };
    if let Err(error) = store.save(&j).await {
        if let Some(checkpoint) = checkpoint {
            j.backup_recovery.insert(op.id.clone(), checkpoint);
        }
        return Err(error);
    }
    Ok(())
}
pub async fn observe(store: &Store, id: &str) -> Result<Value, ApiError> {
    let j = store.journal.lock().await;
    let site = j.websites.get(id).cloned().ok_or(ApiError::NotFound)?;
    let resources = j.resources.clone();
    drop(j);
    if site.runtime.r#type == "default-nginx" {
        return observe_default_nginx(store, id, &site).await;
    }
    if site.runtime.r#type != "wordpress" {
        return crate::github::observe(store, id, &site).await;
    }
    let app = resources.get(&component(id, "wordpress"));
    let mut status = if site.deleted {
        "deleted"
    } else {
        "provisioning"
    };
    let mut healthy = None;
    let mut drift = vec![];
    if !site.deleted
        && let Some(app) = app
    {
        match connect() {
            Ok(docker) => match verify(&docker, app, store).await {
                Ok(actual) => {
                    status = if actual["State"]["Running"] == true {
                        "running"
                    } else {
                        "stopped"
                    };
                    if let Some(state) = actual["State"]["Health"]["Status"]
                        .as_str()
                        .filter(|_| actual["State"]["Running"] == true)
                    {
                        healthy = match state {
                            "healthy" => Some(true),
                            "unhealthy" => Some(false),
                            _ => None,
                        };
                        if state == "unhealthy" {
                            status = "unhealthy";
                        }
                    }
                    if actual["HostConfig"]["NanoCpus"].as_i64()
                        != Some((site.runtime.cpu_cores * 1e9) as i64)
                    {
                        drift.push("cpu_limit");
                    }
                    if actual["HostConfig"]["RestartPolicy"]["Name"].as_str()
                        != Some(&site.runtime.restart_policy)
                    {
                        drift.push("restart_policy");
                    }
                    let expected_php = format!("PHP_VERSION={}", site.runtime.php.version);
                    if !actual["Config"]["Env"].as_array().is_some_and(|env| {
                        env.iter()
                            .any(|e| e.as_str().is_some_and(|v| v.starts_with(&expected_php)))
                    }) {
                        drift.push("php_version");
                    }
                    if !actual["Mounts"].as_array().is_some_and(|mounts| {
                        mounts.iter().any(|m| {
                            resources.get(&component(id, "files")).is_some_and(|files| {
                                m["Name"] == files.docker_id && m["Destination"] == "/var/www/html"
                            })
                        })
                    }) {
                        drift.push("files_volume");
                    }
                    if status != site.desired {
                        drift.push("runtime_state");
                    }
                    if actual["HostConfig"]["Memory"].as_i64()
                        != Some(site.runtime.memory_mib as i64 * 1024 * 1024)
                    {
                        drift.push("memory_limit");
                    }
                }
                Err(ApiError::NotFound) => {
                    status = "missing";
                    drift.push("runtime_missing");
                }
                Err(e) => return Err(e),
            },
            Err(_) => status = "unavailable",
        }
    }
    let (database, user) = database_names(id);
    Ok(
        json!({"status":status,"healthy":healthy,"container_id":app.filter(|_|!site.deleted).map(|a|a.docker_id.clone()),"volume_id":resources.get(&component(id,"files")).filter(|_|site.retained_data).map(|a|a.docker_id.clone()),"network_id":resources.get(&component(id,"network")).map(|a|a.docker_id.clone()),"database_name":database,"database_user":user,"http_port":crate::proxy::http_port(store, &site.server_id, http_port()?).await?,"runtime":site.runtime,"primary_https":site.primary_https,"steps":site.steps,"wordpress":site.wordpress,"drift":drift,"retained_data":site.retained_data,"retained_database":site.retained_database}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_are_deterministic_and_isolated() {
        let a = uuid::Uuid::new_v4().to_string();
        let b = uuid::Uuid::new_v4().to_string();
        assert_eq!(component(&a, "files"), component(&a, "files"));
        assert_ne!(component(&a, "files"), component(&b, "files"));
        assert_ne!(component(&a, "files"), component(&a, "database"));
        let (db, user) = database_names(&a);
        assert!(db.len() <= 64 && user.len() <= 32);
        assert!(name(&db) && name(&user));
    }
    #[test]
    fn hostname_rules_prevent_route_injection() {
        for value in ["example.localhost", "a.example.com"] {
            assert!(hostname(value));
        }
        for value in [
            "x`) || Host(`admin",
            "http://example.com",
            "*.example.com",
            "../etc",
            "a..com",
        ] {
            assert!(!hostname(value));
        }
    }
}

pub async fn diagnostics(store: &Store, id: &str) -> Value {
    let j = store.journal.lock().await;
    let steps = j
        .websites
        .get(id)
        .map(|s| s.steps.clone())
        .unwrap_or_default();
    let wordpress_steps = [
        "shared_database",
        "shared_http_proxy",
        "private_storage_network",
        "website_database_user",
        "wordpress_runtime",
        "wordpress_installation",
        "hostname_route",
    ];
    let github_steps = [
        "repository_checkout",
        "build_configuration",
        "container_build",
        "application_runtime",
        "hostname_route",
    ];
    let expected = if j
        .websites
        .get(id)
        .is_some_and(|site| site.runtime.github.is_some())
    {
        github_steps.as_slice()
    } else {
        wordpress_steps.as_slice()
    };
    let next = expected
        .iter()
        .copied()
        .find(|step| !steps.iter().any(|s| s == step))
        .unwrap_or("verification");
    let components = j
        .resources
        .values()
        .filter(|r| r.project_id == id)
        .map(|r| json!({"kind":r.kind,"resource_id":r.resource_id,"docker_id":r.docker_id}))
        .collect::<Vec<_>>();
    json!({"steps":steps,"failed_step":next,"components":components})
}

#[cfg(test)]
mod validation_tests {
    use super::*;
    #[test]
    fn php_branches_support_future_majors_without_accepting_image_syntax() {
        for version in ["8.4", "8.5", "9.0", "10.12"] {
            assert!(valid_php_version(version));
        }
        for version in [
            "0.0",
            "09.0",
            "9.00",
            "9.0.1",
            "9.0-beta",
            "docker.io/x:9.0",
            "9.0\n",
        ] {
            assert!(!valid_php_version(version));
        }
        assert_eq!(wordpress_image("9.0"), "wordpress:php9.0-apache");
        assert_eq!(wordpress_cli_image("9.0"), "wordpress:cli-php9.0");
        assert_eq!(wordpress_image("8.4"), "wordpress:7.1.3-php8.4-apache");
    }

    fn spec() -> WebsiteSpec {
        serde_json::from_value(json!({"server_id":uuid::Uuid::new_v4().to_string(),"title":"Test","hostnames":["test.localhost"],"runtime":{"type":"wordpress","version_policy":"stable","php":{"version":"8.4","memory_mib":128,"upload_mib":64,"execution_seconds":60,"opcache":true},"cpu_cores":1,"memory_mib":512,"restart_policy":"unless-stopped"},"secrets":{"database_password":"a".repeat(64),"admin_password":"unique-administrator-password","admin_username":"owner","admin_email":"owner@example.test","language":"en_US","salts":(["AUTH_KEY","SECURE_AUTH_KEY","LOGGED_IN_KEY","NONCE_KEY","AUTH_SALT","SECURE_AUTH_SALT","LOGGED_IN_SALT","NONCE_SALT"].into_iter().map(|key|(key,"b".repeat(64))).collect::<BTreeMap<_,_>>())},"database_root_password":"c".repeat(64),"command":"deploy","wordpress_command":null,"slug":null,"purge_data":false,"purge_database":false,"acknowledge_no_backup":false})).unwrap()
    }
    fn operation() -> Operation {
        let id = uuid::Uuid::new_v4().to_string();
        Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: id.clone(),
            project_id: id,
            server_identity: "test".into(),
            docker_id: None,
            request: Action::ContainerStart,
        }
    }
    #[test]
    fn validates_both_resource_limits_and_php_memory() {
        let op = operation();
        let mut s = spec();
        assert!(s.validate(&op).is_ok());
        s.runtime.php.memory_mib = 512;
        assert!(s.validate(&op).is_err());
        s.runtime.php.memory_mib = 128;
        s.runtime.php.version = "8.4-alpine".into();
        assert!(s.validate(&op).is_err());
        s.runtime.php.version = "8.4".into();
        s.runtime.cpu_cores = f64::NAN;
        assert!(s.validate(&op).is_err());
    }
    #[test]
    fn rejects_sql_route_and_cli_injection() {
        let op = operation();
        let mut s = spec();
        s.secrets.database_password = "x'; DROP DATABASE mysql; --".into();
        assert!(s.validate(&op).is_err());
        s = spec();
        s.hostnames = vec!["test.localhost`) || Host(`admin.localhost".into()];
        assert!(s.validate(&op).is_err());
        s = spec();
        s.command = "wordpress".into();
        s.wordpress_command = Some("eval".into());
        assert!(s.validate(&op).is_err());
        s.wordpress_command = Some("plugin_activate".into());
        s.slug = Some("../another-site".into());
        assert!(s.validate(&op).is_err());
    }
    #[test]
    fn destructive_operations_require_explicit_acknowledgement() {
        let op = operation();
        let mut s = spec();
        s.command = "delete".into();
        s.purge_data = true;
        assert!(s.validate(&op).is_err());
        s.acknowledge_no_backup = true;
        assert!(s.validate(&op).is_ok());
        s.command = "start".into();
        assert!(s.validate(&op).is_err());
    }
    #[test]
    fn generates_only_declarative_php_settings() {
        let s = spec();
        let ini = php_ini(&s.runtime);
        assert!(ini.contains("memory_limit=128M"));
        assert!(ini.contains("log_errors=On"));
        assert!(ini.contains("display_errors=Off"));
        assert!(!ini.contains(&s.secrets.database_password));
    }
    #[test]
    fn journal_contains_no_credentials_and_remains_backward_compatible() {
        let old: Journal = serde_json::from_value(json!({"resources":{},"operations":{}})).unwrap();
        assert!(old.websites.is_empty());
        let s = spec();
        let record = WebsiteRecord {
            restore_pending: false,
            recovery_backend: None,
            deployment: None,
            managed_database: None,
            server_id: s.server_id,
            hostnames: s.hostnames,
            tls_hosts: Default::default(),
            redirects: Default::default(),
            redirect_destinations: Default::default(),
            primary_https: false,
            route_protection: None,
            backend_target: None,
            runtime: s.runtime,
            steps: vec![],
            desired: "running".into(),
            wordpress: None,
            deleted: false,
            retained_data: true,
            retained_database: true,
        };
        let serialized = serde_json::to_string(&record).unwrap();
        assert!(!serialized.contains("password"));
        assert!(!serialized.contains(&"a".repeat(64)));
        assert!(
            serde_json::from_str::<WebsiteRecord>(&serialized)
                .unwrap()
                .route_policy()
                .backend_site
                .is_none()
        );
        let mut promoted = record;
        let backend = uuid::Uuid::new_v4().to_string();
        promoted.recovery_backend = Some(backend.clone());
        let saved = serde_json::to_vec(&promoted).unwrap();
        let reopened: WebsiteRecord = serde_json::from_slice(&saved).unwrap();
        assert_eq!(reopened.route_policy().backend_site, Some(backend));
    }

    #[test]
    fn validates_clone_and_staging_commands() {
        let mut s = spec();
        s.command = "staging_refresh".into();
        let op = operation();
        assert!(s.validate(&op).is_err());

        let inst_id = uuid::Uuid::new_v4().to_string();
        let src_id = uuid::Uuid::new_v4().to_string();
        let src_db_id = uuid::Uuid::new_v4().to_string();
        let mut managed_json = json!({
            "instance_id": inst_id,
            "database_id": component(&op.resource_id, "database"),
            "user_id": component(&op.resource_id, "database-user"),
            "instance": {
                "command": "inspect",
                "configuration": {
                    "engine": "mariadb",
                    "version": "11.8",
                    "cpu_cores": 1.0,
                    "memory_mib": 512,
                    "max_connections": 50
                },
                "admin_password": "d".repeat(64),
                "monitor_password": "e".repeat(64),
                "bootstrap_password": null,
                "acknowledge_dependencies": false
            }
        });
        let managed: crate::database_websites::ManagedWebsiteDatabase =
            serde_json::from_value(managed_json.take()).unwrap();
        s.managed_database = Some(managed);
        s.clone_source = Some(WebsiteTransferSource {
            source_website_id: src_id,
            source_managed_database: Some(crate::backup::adapters::DatabaseSource {
                instance_id: inst_id,
                database_id: src_db_id,
                admin_password: crate::backup::models::Secret("a".repeat(64)),
            }),
            copy_files: true,
            copy_database: true,
            source_primary_url: Some("https://prod.example.com".into()),
        });
        assert!(s.validate(&op).is_ok());

        s.clone_source.as_mut().unwrap().source_website_id = op.resource_id.clone();
        assert!(s.validate(&op).is_err());
    }
}

#[cfg(test)]
mod command_tests {
    use super::*;
    #[test]
    fn restricts_wordpress_arguments_to_the_selected_operation() {
        assert_eq!(
            wordpress_arguments("core_update", None).unwrap(),
            Some(vec!["core".into(), "update".into(), "--minor".into()])
        );
        assert!(wordpress_arguments("core_update", Some("nightly")).is_err());
        assert!(wordpress_arguments("eval", None).is_err());
        assert!(wordpress_arguments("plugin_activate", None).is_err());
        assert!(wordpress_arguments("plugin_update", Some("../other-site")).is_err());
        assert_eq!(
            wordpress_arguments("plugin_activate", Some("hello")).unwrap(),
            Some(vec!["plugin".into(), "activate".into(), "hello".into()])
        );
    }

    #[test]
    fn renders_staging_safety_mu_plugin_controls() {
        let script = render_staging_safety_mu_plugin(&StagingSafetyConfig {
            block_emails: true,
            block_cron: true,
            block_webhooks: true,
            disable_indexing: true,
        });
        assert!(script.contains("pre_wp_mail"));
        assert!(script.contains("DISABLE_WP_CRON"));
        assert!(script.contains("syscraft_staging_external_blocked"));
        assert!(script.contains("X-Robots-Tag: noindex, nofollow"));
    }

    #[test]
    fn validates_default_nginx_specs_and_escapes_welcome_html() {
        let site_id = uuid::Uuid::new_v4().to_string();
        let server_id = uuid::Uuid::new_v4().to_string();
        let op = Operation {
            id: uuid::Uuid::new_v4().to_string(),
            resource_id: site_id.clone(),
            project_id: site_id,
            server_identity: "local".into(),
            docker_id: None,
            request: Action::ContainerStart,
        };
        let valid_spec: WebsiteSpec = serde_json::from_value(json!({
            "server_id": server_id,
            "command": "deploy",
            "wordpress_command": null,
            "slug": null,
            "purge_data": false,
            "purge_database": false,
            "acknowledge_no_backup": false,
            "title": "Marketing <script>alert(1)</script>",
            "hostnames": ["marketing.localhost"],
            "database_root_password": "a".repeat(64),
            "runtime": {
                "type": "default-nginx",
                "version_policy": "stable",
                "php": {
                    "version": "8.4",
                    "memory_mib": 128,
                    "upload_mib": 64,
                    "execution_seconds": 60,
                    "opcache": true
                },
                "cpu_cores": 1.0,
                "memory_mib": 512,
                "restart_policy": "unless-stopped"
            },
            "secrets": {
                "database_password": "b".repeat(64),
                "admin_password": "",
                "admin_username": "",
                "admin_email": "",
                "language": "en_US",
                "salts": {}
            }
        }))
        .unwrap();
        assert!(valid_spec.validate(&op).is_ok());

        let html = default_nginx_welcome_html(&valid_spec.title, &valid_spec.hostnames[0]);
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("marketing.localhost"));
    }
}

fn validate_default_nginx(spec: &WebsiteSpec, op: &Operation) -> Result<(), ApiError> {
    if uuid::Uuid::parse_str(&spec.server_id).is_err()
        || op.project_id != op.resource_id
        || spec.managed_database.is_some()
        || spec.purge_database
        || spec.restore.is_some()
        || spec.clone_source.is_some()
        || spec.wordpress_command.is_some()
        || spec.slug.is_some()
        || spec.hostnames.is_empty()
        || spec.hostnames.len() > 50
        || spec
            .hostnames
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != spec.hostnames.len()
        || spec.hostnames.iter().any(|v| !hostname(v))
        || ![
            "deploy",
            "configure",
            "domain",
            "start",
            "stop",
            "restart",
            "delete",
        ]
        .contains(&spec.command.as_str())
        || (spec.purge_data && (spec.command != "delete" || !spec.acknowledge_no_backup))
    {
        return Err(ApiError::Validation);
    }
    if let Some(protection) = &spec.route_protection {
        protection.validate()?;
    }
    Ok(())
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

pub(crate) fn default_nginx_welcome_html(title: &str, hostname: &str) -> String {
    let safe_title = escape_html(title);
    let safe_host = escape_html(hostname);
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>{safe_title} — SysCraft</title>\n  <style>\n    body {{ margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f7f7fa; color: #18181f; display: grid; min-height: 100vh; place-items: center; padding: 24px; }}\n    main {{ max-width: 560px; width: 100%; background: #ffffff; border: 1px solid #e4e4eb; border-radius: 10px; padding: 32px; box-shadow: 0 2px 8px rgb(0 0 0 / 0.06); }}\n    .badge {{ display: inline-block; font-size: 12px; font-weight: 600; color: #b81575; background: #fce7f3; border: 1px solid #f9a8d4; border-radius: 999px; padding: 3px 10px; margin-bottom: 14px; }}\n    h1 {{ margin: 0 0 10px; font-size: 22px; }}\n    p {{ margin: 0 0 14px; line-height: 1.55; color: #525260; font-size: 14px; }}\n    code {{ font-family: ui-monospace, monospace; background: #f0f0f5; padding: 2px 6px; border-radius: 4px; color: #18181f; }}\n  </style>\n</head>\n<body>\n  <main>\n    <span class=\"badge\">SysCraft · Default Nginx Site</span>\n    <h1>{safe_title}</h1>\n    <p>This site is active and routed to <code>{safe_host}</code> via an isolated <code>nginx:1.27-alpine</code> container managed by SysCraft.</p>\n    <p>Replace <code>index.html</code> from the website Files tab or deploy another application service to this domain anytime.</p>\n  </main>\n</body>\n</html>\n"
    )
}

async fn execute_default_nginx(
    store: &Store,
    op: &Operation,
    spec: &WebsiteSpec,
    docker: &Docker,
    routing_http_port: u16,
) -> Result<(), ApiError> {
    if matches!(spec.command.as_str(), "deploy" | "configure") {
        let shared = &spec.server_id;
        let proxy = crate::proxy::ensure(
            store,
            op,
            shared,
            &crate::proxy::Settings {
                http_port: routing_http_port,
                https_port: std::env::var("SYSCRAFT_HOSTING_HTTPS_PORT")
                    .unwrap_or_else(|_| "8443".into())
                    .parse()
                    .map_err(|_| ApiError::Validation)?,
                access_logs: false,
                acme: None,
            },
        )
        .await?;
        step(store, op, "shared_http_proxy").await?;

        let network = resource(
            store,
            op,
            &op.resource_id,
            "network",
            Action::NetworkCreate {
                name: label_name(&op.resource_id, "network"),
            },
        )
        .await?;
        let files = resource(
            store,
            op,
            &op.resource_id,
            "files",
            Action::VolumeCreate {
                name: label_name(&op.resource_id, "files"),
            },
        )
        .await?;
        attach_shared(docker, store, &network, &proxy).await?;
        step(store, op, "private_storage_network").await?;

        let container_name = label_name(&op.resource_id, "nginx");
        let app = resource(
            store,
            op,
            &op.resource_id,
            "nginx",
            Action::ContainerCreate {
                config: Box::new({
                    let mut c = config(
                        container_name.clone(),
                        DEFAULT_NGINX_IMAGE.into(),
                        BTreeMap::new(),
                        vec![Mount {
                            resource_id: files.resource_id,
                            destination: "/usr/share/nginx/html".into(),
                            read_only: false,
                        }],
                        vec![network.resource_id],
                        spec.runtime.memory_mib,
                        spec.runtime.cpu_cores,
                    );
                    c.restart_policy = spec.runtime.restart_policy.clone();
                    c
                }),
            },
        )
        .await?;
        start(docker, store, &app).await?;
        if exec(
            docker,
            &app.docker_id,
            vec![
                "test".into(),
                "-f".into(),
                "/usr/share/nginx/html/index.html".into(),
            ],
            vec![],
            None,
        )
        .await
        .is_err()
        {
            let html = default_nginx_welcome_html(&spec.title, &spec.hostnames[0]);
            upload(
                docker,
                &app.docker_id,
                "/usr/share/nginx/html",
                "index.html",
                html.as_bytes(),
            )
            .await?;
        }
        step(store, op, "nginx_runtime").await?;

        {
            let mut j = store.journal.lock().await;
            if let Some(site) = j.websites.get_mut(&op.resource_id) {
                site.backend_target = Some(format!("http://{container_name}:80"));
                site.desired = "running".into();
                site.deleted = false;
                site.retained_data = true;
                site.retained_database = false;
                site.runtime = spec.runtime.clone();
            }
            store.save(&j).await?;
        }
        crate::proxy::apply_website(store, &spec.server_id, &op.resource_id, &spec.hostnames)
            .await?;
        step(store, op, "hostname_route").await?;
    } else {
        let app = own(store, &component(&op.resource_id, "nginx"), "container").await;
        if app.is_ok() || spec.command != "delete" {
            let app = app?;
            verify(docker, &app, store).await?;
            let action = match spec.command.as_str() {
                "start" => Action::ContainerStart,
                "stop" | "delete" => Action::ContainerStop,
                "restart" => Action::ContainerRestart,
                _ => return Err(ApiError::Validation),
            };
            execute_internal(
                store,
                &child(
                    op,
                    &op.resource_id,
                    "nginx",
                    action,
                    Some(app.docker_id.clone()),
                ),
                false,
            )
            .await?;
        }
        if spec.command == "delete" {
            if let Ok(proxy) = own(store, &component(&spec.server_id, "proxy"), "container").await {
                verify(docker, &proxy, store).await?;
                upload(
                    docker,
                    &proxy.docker_id,
                    "/etc/traefik/dynamic",
                    &format!("site-{}.yaml", op.resource_id),
                    b"{}",
                )
                .await?;
            }
            if let Ok(c) = own(store, &component(&op.resource_id, "nginx"), "container").await {
                verify(docker, &c, store).await?;
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "nginx",
                        Action::ContainerStop,
                        Some(c.docker_id.clone()),
                    ),
                    false,
                )
                .await?;
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "nginx",
                        Action::ContainerDelete,
                        Some(c.docker_id),
                    ),
                    false,
                )
                .await?;
            }
            if spec.purge_data {
                let files = own(store, &component(&op.resource_id, "files"), "volume").await?;
                execute_internal(
                    store,
                    &child(
                        op,
                        &op.resource_id,
                        "files",
                        Action::VolumeDelete,
                        Some(files.docker_id),
                    ),
                    false,
                )
                .await?;
            }
        }
        let mut j = store.journal.lock().await;
        if let Some(site) = j.websites.get_mut(&op.resource_id) {
            match spec.command.as_str() {
                "stop" => site.desired = "stopped".into(),
                "start" | "restart" => site.desired = "running".into(),
                "delete" => {
                    site.desired = "deleted".into();
                    site.deleted = true;
                    site.retained_data = !spec.purge_data;
                    site.retained_database = false;
                }
                _ => {}
            }
            store.save(&j).await?;
        }
    }

    let observed = observe(store, &op.resource_id).await?;
    let mut j = store.journal.lock().await;
    if let Some(r) = j.operations.get_mut(&op.id) {
        r.result = Some(observed);
    }
    store.save(&j).await
}

async fn observe_default_nginx(
    store: &Store,
    id: &str,
    site: &WebsiteRecord,
) -> Result<Value, ApiError> {
    let resources = store.journal.lock().await.resources.clone();
    let app = resources.get(&component(id, "nginx"));
    let mut status = if site.deleted {
        "deleted"
    } else {
        "provisioning"
    };
    let mut healthy = None;
    let mut drift = vec![];
    if !site.deleted
        && let Some(app) = app
    {
        match connect() {
            Ok(docker) => match verify(&docker, app, store).await {
                Ok(actual) => {
                    status = if actual["State"]["Running"] == true {
                        healthy = Some(true);
                        "running"
                    } else {
                        "stopped"
                    };
                    if status != site.desired {
                        drift.push("runtime_state");
                    }
                    if actual["HostConfig"]["RestartPolicy"]["Name"].as_str()
                        != Some(&site.runtime.restart_policy)
                    {
                        drift.push("restart_policy");
                    }
                }
                Err(ApiError::NotFound) => {
                    status = "missing";
                    drift.push("runtime_missing");
                }
                Err(error) => return Err(error),
            },
            Err(_) => status = "unavailable",
        }
    }
    Ok(json!({
        "status": status,
        "healthy": healthy,
        "container_id": app.filter(|_| !site.deleted).map(|a| a.docker_id.clone()),
        "volume_id": resources.get(&component(id, "files")).filter(|_| site.retained_data).map(|a| a.docker_id.clone()),
        "network_id": resources.get(&component(id, "network")).map(|a| a.docker_id.clone()),
        "database_name": "",
        "database_user": "",
        "http_port": crate::proxy::http_port(store, &site.server_id, http_port()?).await?,
        "runtime": site.runtime,
        "primary_https": site.primary_https,
        "steps": site.steps,
        "wordpress": null,
        "drift": drift,
        "retained_data": site.retained_data,
        "retained_database": false,
    }))
}
