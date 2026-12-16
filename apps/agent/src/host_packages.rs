use crate::error::ApiError;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;
use uuid::Uuid;

const APT: &str = "/usr/bin/apt-get";
const DNF: &str = "/usr/bin/dnf";
const UNATTENDED: &str = "/usr/bin/unattended-upgrade";
const AGENT: &str = "/usr/local/libexec/syscraft/syscraft-agent";
const SYSTEMCTL: &str = "/usr/bin/systemctl";
const RUN: &str = "/usr/bin/systemd-run";
const STATE: &str = "/var/lib/syscraft/agent";
const DEBIAN_SECURITY: &str = r#"
#clear Unattended-Upgrade::Allowed-Origins;
#clear Unattended-Upgrade::Origins-Pattern;
Unattended-Upgrade::Origins-Pattern {
    "origin=Debian,label=Debian-Security,codename=${distro_codename}-security";
    "origin=Debian,label=Debian-Security,codename=${distro_codename}";
    "origin=Ubuntu,archive=${distro_codename}-security";
    "origin=UbuntuESMApps,archive=${distro_codename}-apps-security";
    "origin=UbuntuESM,archive=${distro_codename}-infra-security";
};
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "false";
Unattended-Upgrade::Remove-Unused-Dependencies "false";
Unattended-Upgrade::Remove-New-Unused-Dependencies "false";
"#;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Upgrade,
    Security,
    UpgradePackage,
    Install,
    Remove,
}
impl Action {
    fn argument(self) -> &'static str {
        match self {
            Self::Upgrade => "upgrade",
            Self::Security => "security",
            Self::UpgradePackage => "upgrade_package",
            Self::Install => "install",
            Self::Remove => "remove",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Job {
    id: Uuid,
    action: Action,
    package: Option<String>,
    deadline: u64,
}

fn valid_package(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'+' | b'.' | b'-' | b'_'))
}

fn validate(action: Action, package: Option<&str>) -> Result<(), ApiError> {
    match (action, package) {
        (Action::Upgrade | Action::Security, None) => Ok(()),
        (Action::Install | Action::Remove | Action::UpgradePackage, Some(name))
            if valid_package(name)
                && !name.ends_with(['+', '-'])
                && !name.ends_with(".rpm")
                && !name.ends_with(".deb") =>
        {
            Ok(())
        }
        _ => Err(ApiError::Validation),
    }
}

fn manager() -> Result<&'static str, ApiError> {
    if !Path::new("/run/systemd/system").is_dir() || !Path::new(AGENT).is_file() {
        return Err(ApiError::UnsupportedOperation);
    }
    [APT, DNF]
        .into_iter()
        .find(|path| Path::new(path).is_file())
        .ok_or(ApiError::UnsupportedOperation)
}

pub async fn inventory() -> Result<serde_json::Value, ApiError> {
    let manager = manager()?;
    let (binary, args) = if manager == APT {
        (
            "/usr/bin/dpkg-query",
            vec!["-W", "-f=${db:Status-Status}\t${Package}\t${Version}\\n"],
        )
    } else {
        (
            "/usr/bin/rpm",
            vec![
                "-qa",
                "--qf",
                "installed\t%{NAME}\t%{VERSION}-%{RELEASE}\\n",
            ],
        )
    };
    let mut installed = Command::new(binary);
    installed.args(args).kill_on_drop(true);
    let (output, updates) = tokio::join!(
        tokio::time::timeout(Duration::from_secs(8), installed.output()),
        cached_updates(manager),
    );
    let output = output
        .map_err(|_| ApiError::Timeout)?
        .map_err(|_| ApiError::InfrastructureUnavailable)?;
    if !output.status.success() {
        return Err(ApiError::InfrastructureUnavailable);
    }
    let mut packages = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            if fields.next()? != "installed" {
                return None;
            }
            let name = fields.next()?;
            let version = fields.next()?;
            (valid_package(name) && version.len() <= 120 && !version.chars().any(char::is_control))
                .then(|| (name.to_owned(), version.to_owned()))
        })
        .collect::<Vec<_>>();
    packages.sort_unstable();
    packages.dedup();
    let truncated = packages.len() > 2000;
    packages.truncate(2000);
    Ok(serde_json::json!({
        "manager": if manager == APT { "apt" } else { "dnf" },
        "security": manager == DNF || Path::new(UNATTENDED).is_file(),
        "rebootRequired": Path::new("/run/reboot-required").exists(),
        "truncated": truncated,
        "updates": updates,
        "packages": packages.into_iter().map(|(name, version)| serde_json::json!({"name": name, "version": version})).collect::<Vec<_>>(),
    }))
}

#[derive(Serialize, Ord, PartialOrd, Eq, PartialEq)]
struct Update {
    name: String,
    version: String,
}

async fn cached_updates(manager: &str) -> Option<Vec<Update>> {
    let (binary, arguments) = if manager == APT {
        ("/usr/bin/apt", &["list", "--upgradable"][..])
    } else {
        (DNF, &["--cacheonly", "--quiet", "check-upgrade"][..])
    };
    let output = tokio::time::timeout(
        Duration::from_secs(7),
        Command::new(binary)
            .args(arguments)
            .env("LC_ALL", "C")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() && !(manager == DNF && output.status.code() == Some(100)) {
        return None;
    }
    let mut updates = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| parse_update(manager, line))
        .collect::<Vec<_>>();
    updates.sort_unstable();
    updates.dedup();
    updates.truncate(1000);
    Some(updates)
}

fn parse_update(manager: &str, line: &str) -> Option<Update> {
    let mut fields = line.split_whitespace();
    let raw = fields.next()?;
    let version = fields.next()?;
    let name = if manager == APT {
        raw.split_once('/')?.0
    } else {
        fields.next()?;
        raw.rsplit_once('.')?.0
    };
    if !valid_package(name)
        || version.len() > 120
        || !version.bytes().any(|byte| byte.is_ascii_digit())
        || version.chars().any(char::is_control)
    {
        return None;
    }
    Some(Update {
        name: name.to_owned(),
        version: version.to_owned(),
    })
}

fn marker(id: Uuid, suffix: &str) -> std::path::PathBuf {
    Path::new(STATE).join(format!("package-{id}.{suffix}"))
}

pub async fn status(id: Uuid) -> Result<&'static str, ApiError> {
    manager()?;
    let result = tokio::time::timeout(
        Duration::from_secs(4),
        Command::new(SYSTEMCTL)
            .args([
                "show",
                "--property=ActiveState,LoadState",
                &format!("syscraft-package-{id}.service"),
            ])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| ApiError::Timeout)?
    .map_err(|_| ApiError::InfrastructureUnavailable)?;
    if let Ok(result) = tokio::fs::read_to_string(marker(id, "result")).await {
        return Ok(if result == "succeeded" {
            "succeeded"
        } else {
            "failed"
        });
    }
    let output = String::from_utf8_lossy(&result.stdout);
    if !result.status.success() && !output.lines().any(|line| line == "LoadState=not-found") {
        return Err(ApiError::InfrastructureUnavailable);
    }
    Ok(
        match output
            .lines()
            .find_map(|line| line.strip_prefix("ActiveState="))
            .unwrap_or("")
        {
            "activating" | "active" | "reloading" | "deactivating" => "running",
            "failed" => "failed",
            _ if marker(id, "started").exists() => "interrupted",
            _ => "unknown",
        },
    )
}

pub async fn submit(job: Job) -> Result<&'static str, ApiError> {
    validate(job.action, job.package.as_deref())?;
    let manager = manager()?;
    if matches!(job.action, Action::Security) && manager == APT && !Path::new(UNATTENDED).is_file()
    {
        return Err(ApiError::UnsupportedOperation);
    }
    let current = status(job.id).await?;
    if current != "unknown" {
        return Ok(current);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| ApiError::Internal)?
        .as_millis();
    if now >= u128::from(job.deadline) {
        return Err(ApiError::Validation);
    }
    let mut command = Command::new(RUN);
    command.args([
        "--quiet",
        "--no-block",
        "--system",
        "--unit",
        &format!("syscraft-package-{}", job.id),
        "--property=Type=exec",
        "--setenv=DEBIAN_FRONTEND=noninteractive",
        "--",
        AGENT,
        "--host-package-job",
        &job.id.to_string(),
        job.action.argument(),
        &job.deadline.to_string(),
    ]);
    if let Some(package) = job.package {
        command.arg(package);
    }
    let output = tokio::time::timeout(Duration::from_secs(5), command.kill_on_drop(true).output())
        .await
        .map_err(|_| ApiError::Timeout)?
        .map_err(|_| ApiError::InfrastructureUnavailable)?;
    if output.status.success() {
        return Ok("running");
    }
    let current = status(job.id).await?;
    if current == "unknown" {
        Err(ApiError::InfrastructureUnavailable)
    } else {
        Ok(current)
    }
}

pub async fn execute(
    id: Uuid,
    action: &str,
    deadline: u64,
    package: Option<&str>,
) -> Result<(), Box<dyn std::error::Error>> {
    let action: Action = serde_json::from_value(serde_json::Value::String(action.to_owned()))?;
    validate(action, package)?;
    let manager = manager()?;
    tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(marker(id, "started"))
        .await?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_millis();
    let result = if now >= u128::from(deadline) {
        Err("Package job missed its latest start".into())
    } else {
        apply(id, manager, action, package).await
    };
    let temporary = marker(id, "tmp");
    tokio::fs::write(
        &temporary,
        if result.is_ok() {
            "succeeded"
        } else {
            "failed"
        },
    )
    .await?;
    tokio::fs::rename(temporary, marker(id, "result")).await?;
    result
}

async fn checked(command: &mut Command) -> Result<(), Box<dyn std::error::Error>> {
    if command.status().await?.success() {
        Ok(())
    } else {
        Err("Package manager failed".into())
    }
}

async fn apply(
    id: Uuid,
    manager: &str,
    action: Action,
    package: Option<&str>,
) -> Result<(), Box<dyn std::error::Error>> {
    // All SysCraft jobs share this lock; the package manager still enforces its own locks.
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open("/run/syscraft/host-packages.lock")?;
    use std::os::fd::AsRawFd;
    // SAFETY: the live file descriptor is held until the package transaction finishes.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err("Another SysCraft package job is running".into());
    }
    if manager == APT {
        if !matches!(action, Action::Remove) {
            checked(Command::new(APT).args(["-o", "APT::Update::Error-Mode=any", "update"]))
                .await?;
        }
        if matches!(action, Action::Security) {
            let config = marker(id, "apt.conf");
            tokio::fs::write(&config, DEBIAN_SECURITY).await?;
            let result = checked(Command::new("/usr/bin/python3").args([
                "-I", "-c",
                "import apt, apt_pkg, runpy, sys; apt_pkg.read_config_file(apt_pkg.config, sys.argv.pop(1)); sys.argv[0] = '/usr/bin/unattended-upgrade'; runpy.run_path(sys.argv[0], run_name='__main__')",
            ]).arg(&config)).await;
            let _ = tokio::fs::remove_file(config).await;
            return result;
        }
        if let Some(name) = package {
            // APT can interpret a missing name as a regular expression. Require an exact record.
            let output = Command::new("/usr/bin/apt-cache")
                .args(["show", "--no-all-versions", "--", name])
                .output()
                .await?;
            if !output.status.success()
                || !String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .any(|line| line.strip_prefix("Package: ") == Some(name))
            {
                return Err("Exact package name was not found".into());
            }
        }
        let mut command = Command::new(APT);
        command.args(["-y", "-o", "Dpkg::Options::=--force-confold"]);
        if !matches!(action, Action::Remove) {
            command.arg("--no-remove");
        }
        if matches!(action, Action::UpgradePackage) {
            command.args(["--only-upgrade", "install"]);
        } else {
            command.arg(action.argument());
        }
        if let Some(name) = package {
            command.args(["--", name]);
        }
        checked(&mut command).await
    } else {
        let mut command = Command::new(DNF);
        command.args(["-y", "--setopt=clean_requirements_on_remove=False"]);
        if matches!(action, Action::Security) {
            command.args(["upgrade", "--security"]);
        } else if matches!(action, Action::UpgradePackage) {
            command.arg("upgrade");
        } else {
            command.arg(action.argument());
        }
        if let Some(name) = package {
            command.args(["--", name]);
        }
        checked(&mut command).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_flags_patterns_and_local_package_files() {
        for name in [
            "--assumeyes",
            "./foo.deb",
            "foo.rpm",
            "foo+",
            "foo-",
            "foo*",
            "foo;bar",
        ] {
            assert!(validate(Action::Install, Some(name)).is_err(), "{name}");
        }
        assert!(validate(Action::Install, Some("libssl-dev")).is_ok());
        assert!(validate(Action::Upgrade, Some("libssl-dev")).is_err());
    }

    #[test]
    fn reads_package_candidates_without_repository_headers() {
        let apt = parse_update(
            APT,
            "openssl/stable-security 3.5.5-1 amd64 [upgradable from: 3.5.4-1]",
        )
        .unwrap();
        assert_eq!(
            (apt.name.as_str(), apt.version.as_str()),
            ("openssl", "3.5.5-1")
        );
        let dnf = parse_update(DNF, "openssl.x86_64 1:3.5.5-1.el10 updates").unwrap();
        assert_eq!(
            (dnf.name.as_str(), dnf.version.as_str()),
            ("openssl", "1:3.5.5-1.el10")
        );
        assert!(parse_update(APT, "Listing...").is_none());
        assert!(parse_update(DNF, "Obsoleting Packages").is_none());
    }
}
