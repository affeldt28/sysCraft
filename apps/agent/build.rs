use std::{env, fs, path::Path, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=../../version.json");
    println!("cargo:rerun-if-env-changed=SYSCRAFT_GIT_SHA");

    let target = env::var("TARGET").unwrap_or_else(|_| "unknown".to_string());
    println!("cargo:rustc-env=SYSCRAFT_BUILD_TARGET={target}");

    let git_sha = env::var("SYSCRAFT_GIT_SHA")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            Command::new("git")
                .args(["rev-parse", "--short=12", "HEAD"])
                .output()
                .ok()
                .filter(|out| out.status.success())
                .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=SYSCRAFT_GIT_SHA={git_sha}");

    let manifest_dir = env::var("CARGO_MANIFEST_DIR").unwrap();
    let version_path = Path::new(&manifest_dir).join("../../version.json");
    if let Ok(raw) = fs::read_to_string(&version_path) {
        let pkg_version = env::var("CARGO_PKG_VERSION").unwrap_or_default();
        let needle = format!("\"version\": \"{pkg_version}\"");
        assert!(
            raw.contains(&needle),
            "Cargo.toml workspace version ({pkg_version}) must match version.json"
        );
    }
}
