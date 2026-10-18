> Phase 4 extends this foundation with managed Docker mutations. See [Docker management](docker-management.md) for the current operation APIs, ownership and recovery behavior.

# Phase 3 — persistent, read-only infrastructure monitoring

Ferrix has two explicit data modes. `FERRIX_MODE=demo` preserves the click prototype
without PostgreSQL or an agent. `FERRIX_MODE=live` enables administrator login,
persistent registration/settings/auditing, real host monitoring and Docker discovery.
Development defaults to demo; production defaults to live. There is no fallback from
live failures to demo data. Websites, databases, PHP installations, backups, security,
and notifications remain clearly labeled prototypes. Their simulated operations have
no backend implementation.

## Zero-configuration local development

```sh
bun install
bun run dev
```

Turborepo prepares development configuration before either persistent task starts.
Development uses file-backed **PGlite**, the same Drizzle PostgreSQL schema and migrations,
and a private local Rust agent. There is no separate database service and Docker is
optional. Open `http://127.0.0.1:3000`; the first visit opens `/setup` to choose your own
administrator name, email and password. Later visits require login.

Local data and independent generated secrets live in ignored `.ferrix/development`
with private filesystem permissions. Accounts, settings, local enrollment and sessions
survive development restarts. The local agent is registered automatically. PGlite
migrations run once before the first database access; production PostgreSQL migrations
remain explicit. The setup form is enabled only for managed development, accepts only
the configured loopback origin, and closes transactionally after the first user exists.
There are no shipped credentials and public better-auth signup remains disabled.

`FERRIX_DEV_PORT=3012 bun run dev` changes the web port. `FERRIX_MODE=demo bun run dev`
retains explicit demo mode. The standalone `bun run --filter web dev` keeps externally
supplied configuration; `FERRIX_MODE=demo bun run --filter web dev` starts the UI alone.
Managed development isolates itself from any external `DATABASE_URL` so startup never
migrates an existing PostgreSQL database. Source watching is built in; no `cargo-watch`
installation is needed. Bun and the pinned Rust toolchain remain prerequisites.

Do not use the managed development launcher as a production deployment. Production
requires PostgreSQL, HTTPS, operator-managed secrets and the explicit setup below.

## Default production database

Deployment now sets up a Ferrix-managed PostgreSQL instance and dedicated control-plane
database through `bun run deploy:setup`. See [production deployment](production-deployment.md).
The same instance is reserved for future isolated website databases; Ferrix's own
credentials and database are never shared. The manual setup below is an alternative,
not the default deployment flow.

## Manual external PostgreSQL setup

1. Copy `.env.example` to `.env`. Generate **independent** database, authentication,
   and agent secrets with `openssl rand -hex 32`; do not use example/test passwords.
2. Set `FERRIX_POSTGRES_PASSWORD`, a matching `DATABASE_URL` (URL-encode its password),
   `BETTER_AUTH_SECRET`, `FERRIX_AGENT_TOKEN`, and `FERRIX_MODE=live`. Keep the web
   and agent socket path, identity and token consistent.
3. With a development Docker engine running, start only the dependency:

   ```sh
   docker compose up -d postgres
   bun install
   bun run --filter web db:migrate
   ```

4. Provision the first administrator locally. The password arrives on standard input,
   rather than a command-line argument or persisted setup token. For example, in zsh:

   ```sh
   export FERRIX_ADMIN_EMAIL='your-admin-email'
   export FERRIX_ADMIN_NAME='Your name'
   read -s 'ferrix_password?Choose a password of at least 12 characters: '
   printf '%s' "$ferrix_password" | bun run --filter web admin:setup
   unset ferrix_password
   ```

   Setup takes a PostgreSQL advisory lock and refuses to run if any user exists.
   It hashes the password through better-auth and creates the user/account/audit event
   in one transaction. There is no public signup endpoint or default administrator.
   Use your database administration/recovery procedure if the only administrator loses
   access; email recovery and additional administrator management are not implemented.

5. Run `cargo run -p ferrix-agent --locked` and
   `bun run --filter web dev` in separate terminals. Root `bun run dev` uses its isolated
   PGlite configuration instead of this external PostgreSQL setup. Open the web app and sign in.
6. Register a server under **Servers → Register server** using the `local` enrolled
   connection. Registration stores configuration; it does not install an agent.

PostgreSQL is exposed only on loopback by Compose. The web process receives no Docker
socket mount. The agent alone needs permission to read the Docker socket. Docker
socket access itself is effectively host-administrator access, even though Ferrix
exposes only queries. Run the agent under a dedicated service account with carefully
reviewed permissions. Do not use production containers in integration tests.

Without Docker, system monitoring still works and the UI reports Docker unavailable.
On Docker Desktop, the socket usually differs from `/var/run/docker.sock`; set
`FERRIX_DOCKER_SOCKET` on the agent to the explicitly chosen local socket.

## Persistence and migrations

`apps/console/src/lib/server/db/schema.ts` defines the PostgreSQL schema:

- better-auth user, session, account, verification and persistent rate-limit tables;
- servers: operator enrollment reference, display name, hostname, status, agent version,
  last successful contact and timestamps; no agent credentials;
- server snapshots: CPU, memory, root-disk utilization and receive/transmit rates;
- audit events: actor ID, action, resource, result, time and explicitly selected safe metadata;
- application settings: persistent general application preferences.

`apps/console/drizzle/0000_odd_moon_knight.sql` is the initial Drizzle migration. Run
`bun run --filter web db:generate` after schema changes, review the SQL, and run
`bun run --filter web db:migrate` explicitly. Production application startup never migrates; only managed PGlite development initializes automatically.
Back up PostgreSQL before applying future migrations. No infrastructure is provisioned
by these migrations.

Snapshots are sampled when an active monitoring request succeeds, at most once per
server per minute, with a unique constraint for concurrent requests. Seven-day retention
is enforced on successful polls. There is no background collection while the panel is
unused, and retention cleanup resumes on the next successful poll. Missing intervals
remain gaps rather than invented data. Initial registration is capped at 20 hosts.

## Authentication and authorization

better-auth uses the Drizzle PostgreSQL adapter and its TanStack Start cookie integration.
Each live navigation checks the server session; every infrastructure server function
independently checks administrator authorization. Client guards are not the trust boundary.
Sessions expire after eight hours, are checked against the database, and use HttpOnly,
SameSite=Lax cookies; production requires HTTPS and Secure cookies. Public signup is
disabled and role input is not accepted from clients.

better-auth validates request origins and CSRF protections remain explicitly enabled.
TanStack Start applies its POST server-function CSRF checks to configuration writes.
Authentication uses database-backed limits (five sign-in attempts per minute per path,
20 other requests per minute). Initially a shared per-path bucket is used instead of
trusting spoofable forwarded-IP headers. Review trusted-proxy/IP configuration before
expanding beyond one administrator. Login outcomes are logged without request bodies;
setup, successful sessions, rejected authentication, logout, configuration changes and
log reads produce safe audit events. There is no public administrator enrollment flow.

`DATABASE_URL`, `BETTER_AUTH_SECRET`, agent bearer tokens, certificate private keys,
and internal connection URLs remain server-side. Never put them in `VITE_` variables.
Production additionally needs an HTTPS reverse proxy, protected secret files, database
backups, log rotation, and a deployment-specific service account review.

## Agent trust boundary and enrollment

The browser calls TanStack Start server functions. Only the control plane communicates
with agents. The Rust agent binds a Unix socket; its parent must have mode `0700`, and
the socket has mode `0600`. Both processes initially run under the same service account.
An existing socket is never removed automatically, since it may be a running agent's.
After a crash, verify the old process is gone before removing its stale socket.
Use a service-manager-owned runtime directory such as `/run/ferrix` in production,
rather than relying on `/tmp` across host reboots.

All infrastructure endpoints require a constant-time-checked bearer token. Responses
are versioned, validated with Zod, and checked against an operator-pinned agent identity.
Requests have deadlines, bounded response sizes, no redirect following and safe errors.
HTTP request IDs correlate web and agent logs. Neither side logs headers, environment,
authentication bodies or Docker logs. There are no command execution, filesystem browsing
or infrastructure mutation endpoints.

Server registration accepts an enrollment reference, never a URL, socket path or
credential. Operator-owned `FERRIX_AGENTS` is the explicit SSRF allowlist. With no map,
only the configured `local` Unix socket is enrolled. Example remote enrollment:

```json
{
  "local": {
    "transport": "unix",
    "socket": "/run/ferrix/agent.sock",
    "identity": "host-local",
    "tokenEnv": "FERRIX_AGENT_TOKEN"
  },
  "remote": {
    "transport": "mtls",
    "origin": "https://agent.internal.example:8443",
    "identity": "host-remote",
    "tokenEnv": "FERRIX_REMOTE_AGENT_TOKEN",
    "caFile": "/etc/ferrix/agent-ca.pem",
    "certFile": "/etc/ferrix/control-plane.pem",
    "keyFile": "/etc/ferrix/control-plane.key"
  }
}
```

Remote agents require an independently configured private-network mTLS gateway that
verifies control-plane client certificates and forwards only the versioned GET API to
the agent's private Unix socket. The control plane verifies the gateway's hostname and
CA, presents its client certificate, and checks the agent identity and bearer token.
The Rust binary does not open a remote TCP port or install a gateway automatically.
Do not publish the gateway to the public internet. Example configuration is in
`ops/agent-gateway.nginx.conf`; deployment and certificate enrollment remain operator work.

## Read-only agent API

All paths below are `GET`. Only `/health` and `/ready` are unauthenticated.

| Endpoint | Response |
| --- | --- |
| `/health`, `/ready` | Agent process health/readiness |
| `/api/v1/status` | API version, agent version and pinned identity |
| `/api/v1/system/info` | Hostname, OS/kernel/architecture, CPU, RAM and uptime |
| `/api/v1/system/metrics` | Timestamped CPU/RAM/root-disk percentages and network rates |
| `/api/v1/system/disks` | Mount/device/filesystem and capacity information |
| `/api/v1/system/services` | Fixed allowlist of systemd units, or unsupported/unavailable |
| `/api/v1/docker/containers` | Container identity, image, status, ports and safe labels |
| `/api/v1/docker/containers/{id}` | Selected configuration with environment values redacted |
| `/api/v1/docker/containers/{id}/stats` | CPU deltas, RAM, network and block-I/O counters |
| `/api/v1/docker/containers/{id}/logs?tail=100` | Bounded stdout/stderr records with timestamps |

A dedicated blocking worker samples the host every two seconds; handlers read its
cache, never shell out or scan processes per request. Startup can report unavailable
until the first sample completes. Network throughput divides counter differences by
actual elapsed sampling time. Root filesystem utilization is not a sum of duplicate
mount capacities. Unsupported values remain null. Linux systemd queries use zbus with
a fixed allowlist; macOS explicitly reports unsupported.

Bollard queries Docker over the agent's local socket. CPU uses current/previous container
and system counters and online CPU count; RAM subtracts reported inactive file cache.
Missing stats stay unavailable. Docker failure never terminates host monitoring.
Only selected labels, state and network/mount information are returned. Commands,
entrypoints, host mount sources, raw healthcheck output, and arbitrary labels are omitted.

Logs are on demand, tail-limited to 1–500 lines, capped at 64 KiB / 1,000 frames and
subject to an eight-second agent deadline. Container logs can still contain secrets;
only administrators may retrieve them over the secure transport. They are not written
to PostgreSQL or server logs, are not polled, and leave client memory on navigation.
Docker's own daemon/frame buffering is outside Ferrix's control; do not expose the
agent to untrusted Docker API implementations.

## UI, providers and freshness

The original components, routes and mock services remain intact. `RuntimeProvider`
selects the explicit mode; live dashboard/server/container pages reuse existing cards,
forms, tables, searchable selects and charts. `ContainerProvider` has mock and agent
implementations, with no fallback between them. Live creation/start/stop/restart/delete
controls are absent. Other feature sections have an explicit simulation notice.

TanStack Query uses structured infrastructure/server/container keys, 15-second stale
windows, one retry, a 60-second inactive cache, 30-second foreground refresh and no
background polling. Configuration preferences refresh less often and invalidate after
writes. Measurement times and last successful contact are shown separately. Old samples
are marked stale, unavailable agents/Docker are explicit, and absent measurements are
never presented as zero. System information is cached in the control plane for five minutes, with its own update timestamp; metrics refresh every 30 seconds. The agent caches host collection rather than doing it per UI refresh.

The web exposes `/health` and `/ready`. Readiness checks the migrated PostgreSQL server
table in live mode; missing database/migrations produce a safe 503. Deployment health
checks do not imply Docker is available. Error codes cover unauthorized, forbidden,
validation, not-found, agent/Docker unavailable, timeout and internal failure, with a
correlation ID in response headers. Server logs record operation, result and duration.

## Verification

```sh
bun run lint
bun run check-types
bun run test
bun run build
```

Unit tests include migration constraints using isolated PGlite, real better-auth sessions,
signup/CSRF rejection, enrollment validation, socket authentication/identity/error handling,
provider selection and Query caching/invalidation. Rust tests cover real system sampling,
serialization, CPU calculations, redaction, configuration, protected APIs and missing Docker.
Socket tests need permission to bind a temporary local Unix socket.

For repeatable browser integration, prepare a **fresh, dedicated** PostgreSQL database
named `ferrix_e2e` on loopback, then run:

```sh
export FERRIX_TEST_DATABASE_URL='postgresql://TEST_USER:TEST_PASSWORD@127.0.0.1:5432/ferrix_e2e'
export FERRIX_TEST_AGENT_PID_FILE=/tmp/ferrix-e2e-agent.pid
bunx --cwd apps/console playwright install chromium
bun run --filter web test:e2e
```

The fixture harness rejects non-loopback databases or other database names. It applies
migrations and initial-admin setup, starts a private Rust agent and a read-only Docker
fixture socket, and serves a separate live web app on port 3011. It never contacts your
Docker daemon. The browser suite checks login/protection, registration persistence,
connection status, containers/details/redaction/logs, disabled lifecycle actions,
disconnection, logout, and protected navigation. Its known credentials exist only in
this isolated test harness and are never application defaults. Recreate only that test
database before rerunning. CI provides this database as an isolated PostgreSQL service.

Local acceptance was also checked against temporary PostgreSQL 18, a Docker API fixture,
the actual Rust agent, and browser navigation in an isolated development environment.
Real Docker-daemon compatibility and remote production mTLS enrollment require deployment
verification; no existing host containers were created, deleted or restarted.

## Remaining boundaries and next milestone

This phase is a monitoring foundation, not a production hosting/provisioning release.
There is no website/database provisioning, container lifecycle control, backups, CrowdSec
integration, billing, multi-tenancy or automatic agent installation. A stopped Docker daemon
is reported explicitly. Remote gateway deployment, certificate issuance/rotation, database
backup/recovery, administrator recovery and service-account hardening are manual.

Next, validate this foundation on a dedicated Linux staging host with a test Docker daemon
and private mTLS gateway. Exercise certificate rotation, daemon outages, log limits and
restart recovery before designing narrowly authorized infrastructure mutations.

## Integration references

The implementation follows [better-auth’s TanStack Start integration](https://better-auth.com/docs/integrations/tanstack),
[its Drizzle adapter](https://better-auth.com/docs/adapters/drizzle),
[Drizzle’s PostgreSQL integration](https://orm.drizzle.team/docs/get-started-postgresql),
and the installed sysinfo and Bollard APIs.
