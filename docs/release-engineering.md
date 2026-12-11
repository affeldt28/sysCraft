# Versioning & Release Engineering

SysCraft uses unified semantic versioning anchored in `/version.json` and synchronized across all workspace packages and Rust crates.

## Version Layout & Compatibility

`/version.json` defines the canonical release metadata (currently `1.0.0-rc.2`, channel `prerelease`):

| Dimension | Value (`v1.0.0-rc.2`) | Compatibility Behavior |
| --- | --- | --- |
| Control Plane (`web`) | `1.0.0-rc.2` | Embedded via `@syscraft/api-contract/version` |
| Rust Agent (`syscraft-agent`) | `1.0.0-rc.2` | Compiled into `Cargo.toml` & `apps/agent/build.rs` (`--version`) |
| Agent Protocol (`protocolVersion`) | `v1` (protocol number `1`) | Exact protocol match required; incompatible protocol versions fail closed with `unsupported_operation` |
| Minimum Agent Version (`minAgentVersion`) | `0.1.0` | Agents older than `minAgentVersion` (compared using SemVer ordering) are rejected before dispatch |
| PostgreSQL Schema (`databaseSchemaVersion`) | `1` | Checked via Drizzle baseline (`apps/console/drizzle/meta/_journal.json`) |
| Backup Repository / Manifest Format | `2` / `1` | Emitted in backup manifests and `/ready` metadata |
| Config Format (`configFormat`) | `1` | Enforced across installer & production config parsing |

Validate version consistency across `version.json`, root `package.json`, `apps/console/package.json`, `packages/api-contract/package.json`, and `Cargo.toml`:

```sh
docker compose run --rm --no-deps development bun ops/release/check-version.ts --tag v1.0.0-rc.2
```

## Release Channels

- **`prerelease`:** Tags containing a pre-release suffix (for example `v1.0.0-rc.2`, `v1.1.0-beta.1`). Published to GitHub Releases marked `prerelease: true` and pushed to GHCR under immutable `<version>` and `sha-<commit>` tags (never updates `:latest`).
- **`stable`:** Tags without a pre-release suffix (`v1.0.0`, `v1.0.1`). Published as full GitHub Releases and updates the `:latest` container tag alongside immutable `<version>`, `sha-<commit>`, and OCI digest references.

The console's background update checker filters notifications using `SYSCRAFT_RELEASE_CHANNEL` (matching `version.json` by default).

## Build Artifacts & Reproducibility

Every release produces:

1. **Multi-arch Production Container Image** (`linux/amd64`, `linux/arm64`) built from the hardened multi-stage `Dockerfile` (`--target production`), bundling the compiled TanStack Start server, trimmed production `node_modules`, release `syscraft-agent` binary, and verified `restic 0.19.1` with BuildKit SBOM + provenance attestations.
2. **Standalone Rust Agent Tarballs & Binaries** (`syscraft-agent-<tag>-linux-x86_64.tar.gz`, `syscraft-agent-<tag>-linux-aarch64.tar.gz`, plus standalone binaries) compiled inside `rust:1.99.1-slim-bookworm` (`--locked`, `opt-level = 3`, `lto = "thin"`, `strip = "symbols"`, `panic = "abort"`) for broad Linux distribution compatibility.
3. **Installers & Systemd Assets** (`install.sh`, `ops/agent/install-agent.sh`, `ops/agent/uninstall-agent.sh`, `ops/agent/syscraft-agent.service`).
4. **CycloneDX 1.5 SBOM** (`sbom.cdx.json`) generated deterministically from `bun.lock` and `Cargo.lock` using `ops/release/generate-sbom.ts`.
5. **Checksums & Signed Manifest** (`SHA256SUMS`, `SHA256SUMS.sig`, `release-manifest.json`) created and verified via `ops/release/sign-release.ts`.

## Signing & Verification

Release artifacts support dual verification:

- **Ed25519 Release Signing (recommended):**
  - CI signs `SHA256SUMS`, `release-manifest.json`, and canonical agent payloads (`syscraft-agent-release-v1\n<tag>\n<version>\n<protocol>\n<arch>\n<sha256>`) using `SYSCRAFT_RELEASE_SIGNING_PRIVATE_KEY` (PKCS#8 PEM).
  - Verify `SHA256SUMS.sig` offline with OpenSSL (`openssl pkeyutl -verify -pubin -inkey pub.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig`) or via `bun ops/release/sign-release.ts --verify`.
  - Configure `SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY` (SPKI PEM) in the console environment so fleet agent updates verify Ed25519 signatures before dispatch.
- **HMAC-SHA256 Release Signing (private deployments):** Configure `SYSCRAFT_AGENT_RELEASE_SIGNING_KEY` for symmetric HMAC verification of agent releases (`64` hex chars).

## Automated GitHub Actions Pipeline

- **CI (`.github/workflows/ci.yml`):** Runs on pushes and pull requests inside isolated containers: `check_identity.py`, `check-version.ts`, `generate-sbom.ts --check`, Biome, `rustfmt` & `clippy`, TypeScript checks, Vitest + Cargo workspace tests, production image verification, `test_installer.py` & `ops/testing/install.sh` smoke tests, Docker/database/backup/DR integration, security (CrowdSec/Traefik/AppSec), and Playwright acceptance specs.
- **Release (`.github/workflows/release.yml`):** Triggers only on version tags (`v*.*.*`, `v*.*.*-*`) or explicit `workflow_dispatch` referencing an existing tag (`permissions: {}` at root, least-privilege per job). Runs full validation before parallel `build-agent` and `build-image` jobs, signs artifacts, verifies checksums/signatures, and publishes the GitHub Release.
