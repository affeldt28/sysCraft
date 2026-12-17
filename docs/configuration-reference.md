# Configuration Reference

This reference documents SysCraft environment variables, defaults, required secrets, network ports, host storage paths, supported platforms, and resource recommendations.

## Environment Variables

### Control Plane & Database

| Variable | Default / Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Required in production | PostgreSQL connection URL (`postgresql://user:pass@postgres:5432/syscraft`). |
| `BETTER_AUTH_SECRET` | Required (`64` hex) | Secret signing/encryption key for sessions and control-plane operation/website payloads. Preserve across backups. |
| `SYSCRAFT_DATABASE_ENCRYPTION_KEY` | Required (`64` hex) | AES-256-GCM active key for database instance & user credentials. |
| `SYSCRAFT_DATABASE_KEY_ID` | `primary-v1` | Key identifier recorded in credential encryption envelopes. |
| `SYSCRAFT_DATABASE_PREVIOUS_KEYS` | `[]` | JSON array (max 4 entries) of retired `{ keyId, key }` pairs retained for key rotation. |
| `SYSCRAFT_DB_POOL_MAX` | `16` | Maximum PostgreSQL connection pool size (`1–64`, `idleTimeoutMillis: 30000`). |
| `BETTER_AUTH_URL` / `SYSCRAFT_PUBLIC_URL` | Required in setup | Public HTTPS origin of the SysCraft console (for example `https://panel.example.com`). |
| `SYSCRAFT_HTTPS_PROXY` | `caddy` (`install.sh`) / `external` (`syscraft setup`) | Controls whether `caddy` terminates TLS on `80`/`443` or an external proxy forwards to `127.0.0.1:3000`. |
| `SYSCRAFT_TRUST_PROXY` | `0` (`1` in generated production `app.env`) | When set to `1`, reads `X-Forwarded-For` and `X-Real-IP` behind a trusted reverse proxy for client rate limiting. |
| `SYSCRAFT_METRICS_TOKEN` | Optional | Bearer token allowing unauthenticated Prometheus/JSON scrapes of `/api/metrics` without an admin session. |
| `SYSCRAFT_ALLOW_INSTALL_SCHEMA_SYNC` | `1` (installer init only) | Enables schema initialization during explicit `db:init` inside setup containers. |

### Agent & Fleet Communication

| Variable | Default / Required | Description |
| --- | --- | --- |
| `SYSCRAFT_AGENT_SOCKET` | `/run/syscraft/agent.sock` | Local Unix socket path for local console-to-agent RPCs. Parent directory must have mode `0700`. |
| `SYSCRAFT_AGENT_STATE` | `/var/lib/syscraft/agent/operations.json` | Durable JSON journal & ownership store on managed hosts. |
| `SYSCRAFT_AGENT_CREDENTIALS` | `/var/lib/syscraft/agent/remote-credentials.json` | Persisted outbound agent identity and token (`0600`). |
| `SYSCRAFT_AGENT_ID` | `syscraft-local` | Agent identifier used on Unix/mTLS transports. Outbound enrollment generates an immutable identity. |
| `SYSCRAFT_AGENT_TOKEN` | Required for Unix/mTLS | 64-hex bearer & HMAC capability key shared between local agent and console (`agent-token`). |
| `SYSCRAFT_AGENT_PREVIOUS_TOKEN` | Optional | Previous 64-hex token accepted during a bounded rotation window. |
| `SYSCRAFT_AGENT_PREVIOUS_TOKEN_EXPIRES_AT` | Optional | Unix epoch seconds deadline (max 30 minutes ahead) for overlap token validity. |
| `SYSCRAFT_CONTROL_PLANE_URL` | Optional | HTTPS URL of the control plane for outbound-enrolled remote agents. |
| `SYSCRAFT_ENROLLMENT_TOKEN` | Optional | Single-use 64-hex enrollment token passed on initial agent startup. |
| `SYSCRAFT_AGENT_BINARY_PATH` | Optional (`/usr/local/libexec/syscraft/syscraft-agent` in systemd unit) | Writable target path for verified agent binary self-updates (`POST /api/v1/agent/update`). |
| `SYSCRAFT_AGENT_AUTO_RESTART` | `0` (`1` in systemd unit) | When `1`, agent exits `0` cleanly 250 ms after staging a verified update so systemd restarts into the new binary. |
| `SYSCRAFT_DOCKER_SOCKET` | `/var/run/docker.sock` | Local Docker Engine socket path mounted only into the agent container or systemd host. |
| `SYSCRAFT_VOLUME_ROOT` | `/var/lib/syscraft` | Verified non-symlink root directory for bind-backed Docker volumes. |
| `SYSCRAFT_BACKUP_ROOT` | `/var/lib/syscraft/backups` | Local Restic backup repository root. |
| `SYSCRAFT_RESTIC_BIN` | `/usr/local/bin/restic` | Verified official Restic binary path. |

### Releases, Updates, & Installer

| Variable | Default / Required | Description |
| --- | --- | --- |
| `SYSCRAFT_RELEASE_CHANNEL` | Matches `version.json` (`prerelease` for `1.0.0-rc.4`) | Release track (`stable` or `prerelease`) checked by console update notices. |
| `SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY` | Optional (recommended) | Ed25519 SPKI PEM public key used by the control plane to verify signed agent releases. |
| `SYSCRAFT_AGENT_RELEASE_SIGNING_KEY` | Optional | HMAC-SHA256 shared secret alternative for private agent release verification. |
| `SYSCRAFT_GITHUB_OWNER` / `SYSCRAFT_GITHUB_REPO` | `affeldt28` / `syscraft` | Public repository queried for release availability notices. |
| `SYSCRAFT_REF` | `main` | Git ref used by `install.sh` when bootstrapping from source archives. |
| `SYSCRAFT_RELEASE_SHA256` | Optional | Expected 64-hex SHA-256 of the downloaded archive in `install.sh`. |
| `SYSCRAFT_MIN_FREE_MB` | `1024` | Minimum free disk space in MiB required under `/var/lib/syscraft` before install/upgrade. |
| `SYSCRAFT_CONTAINER_IMAGE` | `syscraft:local` | Control-plane/agent container image reference used by `ops/production/compose.yaml`. |
| `SYSCRAFT_PRODUCTION_BUILD` | `1` (use `0` to pull/tag external prebuilt image) | Controls whether `syscraft` CLI builds from source or pulls `SYSCRAFT_CONTAINER_IMAGE`. |
| `RUST_LOG` | `info` | Structured JSON log filter for `syscraft-agent`. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` (bound to `127.0.0.1:3000` by Compose) | Console HTTP listener bind address inside the container. |

## Network Ports

| Port / Socket | Binding | Purpose |
| --- | --- | --- |
| `80/tcp`, `443/tcp` | Public (`caddy` profile) | Control-plane HTTP -> HTTPS redirect and TLS termination via Caddy. |
| `127.0.0.1:3000/tcp` | Loopback only | Console HTTP server (proxied by Caddy or operator's external HTTPS proxy). |
| `5432/tcp` | Compose private network only | Control-plane PostgreSQL 18 (not published to host or public interfaces). |
| `/run/syscraft/agent.sock` | Host root/service `0700` | Private agent control socket. |
| `8080/tcp`, `8443/tcp` (hosting proxy) | Server IP | Managed Traefik HTTP/HTTPS entry points for hosted websites (`SYSCRAFT_HOSTING_*`). Traefik API (`127.0.0.1:9000`) and CrowdSec LAPI remain unpublished. |

## Persistent Directories & Permissions

| Host Path | Mode | Contents |
| --- | --- | --- |
| `/etc/syscraft` | `0700` | `app.env` (`0600`), `agent.env` (`0600`), `auth-secret`, `database-encryption-key`, `agent-token`, `postgres-admin-password`, `syscraft-database-password`, `install-complete`. |
| `/var/lib/syscraft/postgres` | `0711` | PostgreSQL 18 cluster data (`PGDATA` inside retains `0700`). |
| `/var/lib/syscraft/agent` | `0700` | `operations.json`, `remote-credentials.json` (`0600`), `updates/` staging. |
| `/var/lib/syscraft/backups` | `0700` | Local Restic repositories. |
| `/var/lib/syscraft/caddy` | `0700` | Caddy ACME certificates and state. |
| `/var/lib/syscraft/console` | `0700` | Console operational metadata. |
| `/var/lib/syscraft/installer` | `0700` | Retained releases (`current`, `previous` symlinks) and `upgrade-history.jsonl` (`0600`). |
| `/run/syscraft` | `0700` | Transient Unix socket (`agent.sock`). |

## Supported Platforms & Resource Recommendations

- **Supported Operating Systems:** Debian 12/13, Ubuntu 22.04/24.04 (other Docker CE Linux hosts require pre-installed Docker Engine `>= 24` and Compose plugin `>= 2.20`).
- **Supported Architectures:** `x86_64` (`amd64`), `aarch64` (`arm64`).
- **Dependencies:** Docker Engine + Buildx + Compose v2 on control-plane hosts; `systemd`, `sha256sum`, `curl`/`wget`, `openssl` on native agent hosts.
- **Resource Recommendations:**
  - **Control plane host:** Minimum 2 vCPU, 2 GiB RAM, 10 GiB free disk (recommended 4+ GiB RAM when hosting websites/databases on the same node).
  - **Remote managed agent host (agent only):** < 64 MiB RSS idle (`syscraft-agent` release binary measured at ~7 MiB idle RSS); systemd unit caps `MemoryMax=512M` and `LimitNOFILE=65536`.
