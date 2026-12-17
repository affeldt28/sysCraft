# Operations, Upgrades, and Disaster Recovery

This runbook covers fresh control-plane and Linux agent installations, safe upgrades, rollback boundaries, disaster recovery, and operational diagnostics.

## Fresh Control-Plane Installation

SysCraft runs the control plane via Docker Compose (`ops/production/compose.yaml`) and never modifies or stops pre-existing web servers (`Nginx`, `Apache`, `Traefik`, `Plesk`) or databases.

### Interactive Installation

```sh
curl -fsSL https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh -o install.sh
sudo sh install.sh
```

The installer executes these checks before starting containers:

1. Validates root execution, Linux OS, `x86_64`/`aarch64` architecture, and free disk space (`>= 1024 MiB` by default via `SYSCRAFT_MIN_FREE_MB`).
2. Verifies local Docker Engine (`unix:///var/run/docker.sock`) and Compose v2 availability (or installs Docker CE packages on Ubuntu/Debian when absent; refuses conflicting distro packages without removing them).
3. Checks ports `80`, `443`, and `127.0.0.1:3000` (when `SYSCRAFT_HTTPS_PROXY=caddy`) and exits with a conflict notice if any listener already binds them.
4. Optionally verifies the downloaded source archive against `SYSCRAFT_RELEASE_SHA256`.
5. Creates `0700` directories under `/etc/syscraft`, `/var/lib/syscraft/*`, and `/run/syscraft` (rejecting symlinks).
6. Generates random secrets (`auth-secret`, `database-encryption-key`, `agent-token`, PostgreSQL credentials), initializes the single Drizzle PostgreSQL baseline, creates the initial administrator via stdin, starts services, and verifies readiness (`/ready` on console and agent) + HTTPS reachability.

### Unattended Installation

```sh
sudo env \
  SYSCRAFT_PUBLIC_URL=https://panel.example.com \
  SYSCRAFT_ADMIN_EMAIL=admin@example.com \
  SYSCRAFT_ADMIN_NAME=Administrator \
  SYSCRAFT_ADMIN_PASSWORD_FILE=/root/syscraft-admin-password \
  SYSCRAFT_HTTPS_PROXY=caddy \
  sh install.sh --non-interactive
```

To use an existing reverse proxy (forwarding HTTPS traffic to `127.0.0.1:3000`), pass `SYSCRAFT_HTTPS_PROXY=external`.

## Native Linux Agent Installation

Managed Linux servers run `syscraft-agent` as a native systemd unit (`ops/agent/syscraft-agent.service`) communicating outbound to the control plane over HTTPS + HMAC-signed reverse tunnel.

1. In the console, go to **Servers** (`/servers`, **Enrollment tokens** panel) and generate a single-use 64-hex token.
2. On the target Linux server (`x86_64` or `aarch64`):

```sh
sudo sh ops/agent/install-agent.sh \
  --version v1.0.0-rc.4 \
  --control-plane-url https://panel.example.com \
  --enrollment-token <64-hex-token> \
  --public-key /path/to/syscraft-release.pub.pem
```

The installer:
- Detects architecture and downloads the verified release tarball plus `SHA256SUMS` (and `SHA256SUMS.sig` when `--public-key` is given).
- Installs the binary to `/usr/local/libexec/syscraft/syscraft-agent` (`0755`), writes `/etc/syscraft/agent.env` (`0600`), configures `MemoryMax=512M`, `CPUQuota=150%`, `NoNewPrivileges=yes`, and enables `syscraft-agent.service` with automatic restart (`Restart=on-failure`, `RestartSec=5s`).
- Never modifies unrelated Docker containers, volumes, or networks.

To uninstall the native agent (preserving hosted Docker workloads by default, or add `--purge` to delete agent credentials/state):

```sh
sudo sh ops/agent/uninstall-agent.sh
```

## Control-Plane Upgrades

1. **Inspect available version:**

```sh
sudo syscraft check-update
```

2. **Prepare:** Check disk space, verify `/ready` returns HTTP `200`, and back up `/etc/syscraft` and PostgreSQL off-host before upgrading.
3. **Apply upgrade:**

```sh
sudo syscraft update <release-tag>
```

`syscraft update` automatically performs:
- Tag validation and free disk-space verification.
- Tag-offered release lookup against GitHub releases + optional `SYSCRAFT_RELEASE_SHA256` verification.
- Pre-upgrade `pg_dump` snapshot saved under `/var/lib/syscraft/backups/pre-upgrade/` (`0600`) with the current migration count recorded.
- Controlled build/pull, `console` stop + database initialization/migration check, startup, and readiness polling (`/ready` on console & agent) before shifting `/var/lib/syscraft/installer/current` and recording to `/var/lib/syscraft/installer/upgrade-history.jsonl`.

### Rollback Procedure & Limitations

```sh
sudo syscraft rollback
```

`syscraft rollback` inspects the recorded migration count for `previous` against the live PostgreSQL `_migrations` table count:
- **Safe rollback:** If schema version matches, SysCraft restores the `previous` release symlink, restarts services, and verifies `/ready`.
- **Unsafe rollback refused:** If migrations have advanced, `syscraft rollback` **refuses** rather than risking application/schema corruption or overwriting newer database state. Restore from the pre-upgrade `pg_dump` or off-host backup manually if downgrading across schema versions is explicitly required.

## Rust Agent Fleet Upgrades

Fleet updates (`agent_update` in **Servers**, **Fleet operations** panel) require:
- A signed `VerifiedAgentRelease` matching Ed25519 (`SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY`) or HMAC (`SYSCRAFT_AGENT_RELEASE_SIGNING_KEY`).
- Protocol compatibility (`v1`) and architecture match (`x86_64` or `aarch64`).

Rollout controls:
- **Staggered / Canary / Bounded Concurrency:** Never upgrades an entire fleet blindly; `canary` validates node 1 first and halts on failure, while `staggered` / bounded `parallel` batches halt remaining pending targets if `>= 50%` of any batch fails.
- **Agent-side verification:** `POST /api/v1/agent/update` downloads only HTTPS (or gated local/file in isolated tests), streams to `/var/lib/syscraft/agent/updates/` with `O_NOFOLLOW`, verifies SHA-256, runs staged binary `--version`, backs up the running binary to `<binary>.previous`, atomically renames, records update history in the durable journal, and exits `0` for systemd restart when `SYSCRAFT_AGENT_AUTO_RESTART=1`.
- **Post-restart check:** The control plane invalidates cached identity and polls `/api/v1/status` (`skipCache: true`) before marking the target `Succeeded`.

## Disaster Recovery Runbook

1. **Preserve / Recover Cryptographic Material First:** Restore `/etc/syscraft/` (`auth-secret`, `database-encryption-key`, `SYSCRAFT_DATABASE_PREVIOUS_KEYS`, `agent-token`, env files) with `0700` dir and `0600` file permissions. Without `BETTER_AUTH_SECRET` and `SYSCRAFT_DATABASE_ENCRYPTION_KEY`, encrypted credentials and payloads in PostgreSQL cannot be decrypted.
2. **Restore PostgreSQL Control-Plane State:** Restore your `pg_dump` or `/var/lib/syscraft/postgres` backup into `/var/lib/syscraft/postgres` (`0711` parent, `0700` cluster dir).
3. **Restore Managed Workloads & Restic Repositories:** Restore `/var/lib/syscraft/backups`, `/var/lib/syscraft/agent`, and `/var/lib/syscraft/<managed-volume>` directories or restore snapshots directly via SysCraft's Restic recovery flows into clean target volumes/databases.
4. **Reconcile & Reconnect Agents:**
   - Local agent reconnects over `/run/syscraft/agent.sock` using the restored `agent-token`.
   - Enrolled remote agents reconnect autonomously using their persisted `/var/lib/syscraft/agent/remote-credentials.json` (`0600`) to `SYSCRAFT_CONTROL_PLANE_URL`, reconcile active/interrupted operations from durable journals, and resume heartbeats.
   - Verify recovered state cleanly in the UI or via `/api/diagnostics` before directing production traffic.

## Health Endpoints, Metrics, & Troubleshooting

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | Public (no secrets exposed) | Process liveness (`version`, `uptimeSeconds`). |
| `GET /ready` | Public (safe summary) | Readiness check: PostgreSQL connectivity, Drizzle migration baseline count, local agent availability & Docker status. Returns HTTP `503` when critical dependencies are unhealthy. |
| `GET /api/metrics` | Admin session OR `Authorization: Bearer $SYSCRAFT_METRICS_TOKEN` | Prometheus text (`format=prometheus`, default) or JSON telemetry: HTTP request latency percentiles, error counters, agent RPC stats, connected sessions, operation queue depth, DB pool stats, backup counts, and server snapshot health. |
| `GET /api/diagnostics` | Admin session | Operator diagnostics for offline agents, failed operations, failing backups, PostgreSQL connectivity, and CrowdSec/Traefik warnings (no secrets leaked). |

### Common Failure Scenarios

- **Agent unreachable (`agent_unavailable`):** Check local `/run/syscraft/agent.sock` (`0700` parent) or `systemctl status syscraft-agent` + `journalctl -u syscraft-agent` on remote nodes. Confirm wall-clock NTP sync (`+/- 45s` capability/tunnel signature window).
- **Docker unavailable:** On control-plane hosts inspect `docker info` and `/var/run/docker.sock` permissions. Hosted websites/databases keep running independently during console downtime.
- **Port conflict during install:** Inspect `ss -H -lnt`. Set `SYSCRAFT_HTTPS_PROXY=external` if Caddy cannot bind `80`/`443`.
- **Traefik / ACME failure:** Check Domains tab DNS inspection and `/api/diagnostics`. Verify TCP `80`/`443` reachability and Traefik dynamic route status.
- **Backup repository failure:** Verify `SYSCRAFT_RESTIC_BIN`, Restic repository passphrase, S3/TLS certificates, and `/var/lib/syscraft/backups` space.

## Host packages and security patches

Open **Servers → Server updates and packages** to inspect installed packages and
available updates from the host’s package cache. Select a server to install,
update, or remove a package by name. Apply all updates or security patches to one server or
queue them across the fleet. SysCraft refreshes APT metadata before installing
packages or applying updates.

Package jobs require the updated native SysCraft agent on a systemd Linux host
with APT or DNF. APT security-only jobs require `unattended-upgrades`. They
select Debian and Ubuntu security origins and disable unattended reboots. DNF
security jobs select advisories marked as security updates.

Set the earliest and latest start for an off-peak window. The dashboard uses
your browser timezone. The running console dispatches one package job at a
time. Jobs that have yet to start expire after their window closes. A package
transaction may continue after the latest start, and package scripts may
restart services. Cancel queued jobs from the dashboard. For a failed job, use
its ID to find the native agent unit’s logs with
`journalctl -u syscraft-package-<job-id>.service` on that host.
