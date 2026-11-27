# Ferrix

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

## Start development

```sh
sh ferrix dev
```

Open http://127.0.0.1:3000. Docker Compose builds the development toolchain and runs
the console and Rust agent inside a container, with Compose Watch for source changes.
Private secrets and PGlite storage persist in `/srv/ferrix/console/development`.
No host Bun, Node or Rust installation is required. On the
first visit, create your own administrator; later visits show login. Your account,
sessions, server registration and settings survive restarts. Production still uses
PostgreSQL and explicit migrations.

For the standalone UI prototype, run the internal `FERRIX_MODE=demo bun run --filter web dev`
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
All persistent service data is bind mounted beneath `/srv/ferrix/<service>`.
Rust source watching is included in the development launcher; `cargo-watch` is not required.

## Production deployment

Production runs the console, agent and PostgreSQL in containers. `sh ferrix setup` creates
its dedicated control-plane database, private credentials, schema and initial
administrator during deployment. The same instance can later host isolated website
databases, with separate users and permissions.

See [production database deployment](docs/production-deployment.md) for the command,
required HTTPS/admin inputs, persistence and upgrade behavior. PGlite remains the
zero-configuration development database.

## Commands

| Command | Purpose |
| --- | --- |
| `sh ferrix dev` | Start both services with source watching in a container |
| `sh ferrix build` | Build web and Rust inside a container |
| `sh ferrix lint` | Biome, rustfmt and Clippy inside a container |
| `sh ferrix format` | Apply Biome and rustfmt inside a container |
| `sh ferrix check-types` | TypeScript and Cargo checks inside a container |
| `sh ferrix test` | Web and Rust tests inside a container |
| `sh ferrix check` | Biome checks inside a container |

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
curl --unix-socket /tmp/ferrix-agent/agent.sock http://localhost/health
```

Infrastructure endpoints require a bearer token and an enrolled, verified agent identity.
Remote connections require a private mTLS gateway; see the backend guide.

## Current limitations

Verified Ferrix-managed Docker resources, WordPress websites and database instances support live lifecycle operations. Backup execution and CrowdSec integration remain prototype-only. Production deployment,
private mTLS certificate enrollment, administrator recovery, and database backups require
operator setup. Tests use a dedicated Docker API fixture and never change existing containers.

### Web icons and dropdowns

Ferrix reuses Company Run v2's searchable Radix selection pattern and SVG sprite pipeline.
All selection menus support filtering, keyboard selection, and an empty result state.

Add icon SVGs in `apps/console/other/svg-icons`, including the structured `icon-source`
comment identifying their provider and original path. Run `bun run --filter web build:icons`
to regenerate the sprite, `IconName` type, and source/license catalog. Generation also
runs before console development, builds, and type checks. Use the typed `Icon` component
in `apps/console/src/components/ui/icon.tsx`; the named exports in `icons.tsx` provide
convenient components for shared navigation definitions. Source licenses are retained
in `apps/console/other/svg-icons/licenses`.
