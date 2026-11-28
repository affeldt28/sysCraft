# SysCraft

The console and infrastructure use the [SysCraft identity](docs/brand/IDENTITY_MIGRATION_REPORT.md).
This pre-release clean break uses `syscraft` commands, `@syscraft` packages,
`SYSCRAFT_*` settings and `/var/lib/syscraft` persistent data. Previous development
installations require a deliberate fresh setup; no compatibility aliases are provided.

GitHub App deployments support static builds and managed Docker Compose applications.
See [GitHub deployments](docs/github-deployments.md) for account setup, repository
access, push deployment and persistent storage.

A lightweight, open-source server and web hosting control panel. Phase 5 adds
WordPress provisioning, shared MariaDB and HTTP routing, persistent website data,
runtime configuration, WP-CLI management and real website lifecycle operations.
The original prototype remains available in explicit demo mode.

Phase 7 adds private MariaDB/PostgreSQL instances, native database and user provisioning, credentials, permissions, monitoring and application associations. See the [database management guide](docs/databases.md).

Phase 6 is in progress. The [reverse proxy guide](docs/proxy.md) describes the managed Traefik foundation and remaining milestones.

See the [WordPress hosting guide](docs/hosting.md) for runtime design, development
HTTP access, storage retention, encrypted credentials and isolated hosting tests.
Real website deployment requires Docker Engine on the selected server. Starting
the console is supported through the container launchers below.

See the [Docker management guide](docs/docker-management.md) for operations, ownership,
recovery, security limits and isolated integration tests.

See the [backend setup and security guide](docs/backend-foundation.md) for live setup,
initial administrator provisioning, migrations, agent APIs, development integration
checks and deployment boundaries.

## Install on a server

Use a Linux **amd64 or arm64** server with root/sudo access. The installer can
install Docker Engine, Buildx and Compose on a fresh **Ubuntu or Debian** server
using Docker's official package repository. On other Linux distributions, install
Docker Engine, Buildx and the Compose plugin first (Compose 2.20 or newer).

Point a public hostname, such as `panel.example.com`, at the server before starting.
The default installation starts a Caddy container for HTTPS; ports **80 and 443**
must be available and reachable. If you already have an HTTPS reverse proxy, use
the external-proxy option below instead.

The canonical upstream repository must be published at `affeldt28/syscraft` for
the download commands below. For a local checkout, run `sudo sh install.sh`.

Download and run the installer directly from this repository:

```sh
installer_script="$(mktemp)"
curl -fsSL https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh -o "$installer_script" && sudo sh "$installer_script"
```

Or use wget:

```sh
installer_script="$(mktemp)"
wget -qO "$installer_script" https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh && sudo sh "$installer_script"
```

The script prompts for the public HTTPS URL, administrator email and initial
password. It reads prompts from the terminal, so `curl … | sudo sh` also works.
It then:

1. Creates private configuration in `/etc/syscraft`, runtime sockets in
   `/run/syscraft` and persistent service directories under `/var/lib/syscraft`.
2. Checks or installs Docker, downloads the source archive, and builds the images.
3. Generates persistent secrets, starts PostgreSQL, initializes the schema and creates
   the initial administrator and local server registration.
4. Starts the agent and console, waits for readiness, then starts Caddy for HTTPS.
5. Installs the `syscraft` management command and records the active source release.

Open the URL you entered and sign in. Caddy obtains and renews the certificate
automatically once DNS and network access are correct. PostgreSQL is not exposed;
the console's direct port is bound to `127.0.0.1:3000`. Caddy configures HTTPS for
the control panel; hosted websites continue to use SysCraft's hosting proxy.
All application code, dependency installation, builds and migrations run inside
containers. The host runs only the installer, Docker and shell orchestration.

| Host directory | Contents |
| --- | --- |
| `/var/lib/syscraft/postgres` | PostgreSQL data |
| `/var/lib/syscraft/agent` | Agent journal and deployment controller state |
| `/run/syscraft` | Transient agent Unix socket |
| `/etc/syscraft` | Private secrets and installation settings |
| `/var/lib/syscraft/caddy` | HTTPS certificates and proxy state |
| `/var/lib/syscraft/backups` | Backup repositories |
| `/var/lib/syscraft/console` | Console development data when used |
| `/var/lib/syscraft/installer` | Downloaded source releases and the active release link |

Managed website, database and GitHub deployment data is created under its own
`/var/lib/syscraft/<service>` directory when provisioned.

For an existing reverse proxy, run the downloaded script with:

```sh
sudo env SYSCRAFT_HTTPS_PROXY=external sh "$installer_script"
```

Choose that option on the first installation if ports 80/443 are already in use. Configure your
proxy to forward the HTTPS origin to `127.0.0.1:3000`; no Caddy ports are published
by this option on a fresh installation.

For an unattended installation, create a private, single-line password file and set:

```sh
sudo env \
  SYSCRAFT_PUBLIC_URL=https://panel.example.com \
  SYSCRAFT_ADMIN_EMAIL=admin@example.com \
  SYSCRAFT_ADMIN_NAME=Administrator \
  SYSCRAFT_ADMIN_PASSWORD_FILE=/root/syscraft-admin-password \
  sh "$installer_script" --non-interactive
```

The password file must contain 12–128 characters; it is read into memory and sent
to the setup container through stdin, never saved to the installation settings.
The operator-provided password file is left in place. Use `SYSCRAFT_REF=<tag-or-commit>`
to select a source revision (default `main`), and download `install.sh` from the
same revision for a pinned installation. `SYSCRAFT_INSTALL_DOCKER=0` disables
automatic Docker installation.
Remove the downloaded script when finished with `rm -f "$installer_script"`.

### Manage and update

```sh
sudo syscraft logs
sudo syscraft down
sudo syscraft up
```

Rerun the installer to download and deploy an update. This pre-release project
maintains one fresh-install schema baseline, without an upgrade migration chain.
Schema-changing updates require a deliberately selected fresh database; the
installer does not reset existing data. When the schema is unchanged, it
reuses saved settings, secrets, database data and existing administrator accounts;
successful repeat installations do not ask for another password. Back up
`/var/lib/syscraft` before upgrades. Existing named volumes are not migrated automatically.
Source releases are retained under `/var/lib/syscraft/installer/releases`; `current` is
updated only after the new stack passes readiness checks, and `previous` records
the earlier source release. This is not an automatic database rollback mechanism.

If installation fails, keep the service data and retry after resolving the reported
error. A retry of a first installation may ask for the initial password again; it
never resets an existing administrator. The source-level setup command remains
available as `sh syscraft setup` for operators deploying from a checkout. See the
[container deployment guide](docs/production-deployment.md) for that workflow.

## Start development

```sh
sh syscraft dev
```

Open http://127.0.0.1:3000. Docker Compose builds the development toolchain and runs
the console and Rust agent inside a container, with Compose Watch for source changes.
Private secrets and PGlite storage persist in `/var/lib/syscraft/console/development`.
No host Bun, Node or Rust installation is required. On the
first visit, create your own administrator; later visits show login. Your account,
sessions, server registration and settings survive restarts. Production still uses
PostgreSQL and explicit schema initialization.

For the standalone UI prototype, run the internal `SYSCRAFT_MODE=demo bun run --filter web dev`
command inside the development container.
That mode needs no agent, database, credentials or Rust runtime.
It includes websites, containers, servers, PHP versions, databases, backups, security, activity,
notifications, and settings. Mock changes survive navigation and reset on refresh.
Only theme and sidebar preferences persist locally. See the [prototype guide](docs/ui-prototype.md)
for workflows, state architecture, verification, limitations, and future integration points.
The remaining setup below is for running the web and Rust agent together.

## Stack and structure

- `apps/console`: TanStack Start, React, strict TypeScript, Tailwind CSS, and shadcn/ui.
- `apps/agent`: Tokio/Axum Unix-socket service with system metrics, Bollard discovery and JSON logs.
- `apps/core`: shared Rust domain types and configuration errors.
- `packages/api-contract`: versioned TypeScript wire types and response validation.
- `packages/typescript-config`: shared strict compiler settings.
- `tooling/rust`: a private Bun workspace package that invokes Cargo at the root.

Turborepo orchestrates tasks, Bun manages JavaScript dependencies, Biome checks
JavaScript/TypeScript and formatting, and Cargo owns Rust dependencies and builds.
See [architecture](docs/architecture.md) for the trust boundary and API contract.

## Prerequisites

Install Docker Engine and Docker Compose with Watch support. The Dockerfile pins
Bun 1.4.2, Node.js 24 and Rust 1.99.1 with rustfmt and Clippy inside the image.
All persistent service data is bind mounted beneath `/var/lib/syscraft/<service>`.
Rust source watching is included in the development launcher; `cargo-watch` is not required.

## Production deployment

Production runs the console, agent and PostgreSQL in containers. `sh syscraft setup` creates
its dedicated control-plane database, private credentials, schema and initial
administrator during deployment. The same instance can later host isolated website
databases, with separate users and permissions.

See [production database deployment](docs/production-deployment.md) for the command,
required HTTPS/admin inputs, persistence and upgrade behavior. PGlite remains the
zero-configuration development database.

## Commands

| Command | Purpose |
| --- | --- |
| `sh syscraft dev` | Start both services with source watching in a container |
| `sh syscraft build` | Build web and Rust inside a container |
| `sh syscraft lint` | Biome, rustfmt and Clippy inside a container |
| `sh syscraft format` | Apply Biome and rustfmt inside a container |
| `sh syscraft check-types` | TypeScript and Cargo checks inside a container |
| `sh syscraft test` | Web and Rust tests inside a container |
| `sh syscraft check` | Biome checks inside a container |

Direct Bun/Cargo commands elsewhere in the guides are internal container commands.
Existing named volumes require explicit data migration; see the deployment guide.

Web builds require no running database or agent. Agent credentials are validated by the agent at startup and by the control plane when connecting.
The CI workflow generates a temporary token; no running agent or production
services are required by its tests or build. All checks use the committed lockfiles.
Web build output is cached by Turbo. Cargo uses its own incremental build cache;
Rust Turbo caching is disabled to avoid restoring incompatible platform artifacts.
Development and formatting tasks are never cached.

The agent listens on a private Unix socket, with no TCP listener. Public health:

```sh
curl --unix-socket /tmp/syscraft-agent/agent.sock http://localhost/health
```

Infrastructure endpoints require a bearer token and an enrolled, verified agent identity.
Remote connections require a private mTLS gateway; see the backend guide.

## Current limitations

Verified SysCraft-managed Docker resources, WordPress websites and database instances support live lifecycle operations. Backup execution and CrowdSec integration remain prototype-only. Production deployment,
private mTLS certificate enrollment, administrator recovery, and database backups require
operator setup. Tests use a dedicated Docker API fixture and never change existing containers.

### Web icons and dropdowns

SysCraft reuses Company Run v2's searchable Radix selection pattern and SVG sprite pipeline.
All selection menus support filtering, keyboard selection, and an empty result state.

Add icon SVGs in `apps/console/other/svg-icons`, including the structured `icon-source`
comment identifying their provider and original path. Run `bun run --filter web build:icons`
to regenerate the sprite, `IconName` type, and source/license catalog. Generation also
runs before console development, builds, and type checks. Use the typed `Icon` component
in `apps/console/src/components/ui/icon.tsx`; the named exports in `icons.tsx` provide
convenient components for shared navigation definitions. Source licenses are retained
in `apps/console/other/svg-icons/licenses`.
