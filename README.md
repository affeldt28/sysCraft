![sysCraft — Your systems. Your freedom.](docs/brand/brand-banner.svg)

# SysCraft

A self-hosted control panel for websites, containers, databases and servers.
Manage infrastructure through one interface, with light, dark and system themes.

**Pre-release.** SysCraft uses a fresh-install database baseline. Schema changes
may require a new development database; existing data is never reset automatically.

[Install](#install-on-a-server) · [Develop](#development) · [Documentation](#documentation) · [Brand kit](#brand-kit)

## Your infrastructure, in one place

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/review/screenshots/dark-1440-dashboard.png">
  <img src="docs/brand/review/screenshots/light-1440-dashboard.png" alt="SysCraft dashboard showing connected servers, container discovery, resource metrics and audit events" width="1200">
</picture>

Screenshots show the existing application with isolated review accounts and
runtime data. [View the complete light/dark review](docs/brand/review/INDEX.md).

| Area | Existing capabilities | Guide |
| --- | --- | --- |
| Websites | WordPress provisioning, staging, cloning, scheduled maintenance, WP-CLI management, and confined file operations | [Hosting](docs/hosting.md) · [Workflows](docs/phase12-workflows.md) |
| Deployments & environments | Provider-agnostic Git static/Docker builds, rollback, encrypted credentials, and per-environment secrets | [Workflows](docs/phase12-workflows.md) · [GitHub](docs/github-deployments.md) |
| Containers and servers | Inventory, resource monitoring and managed lifecycle operations | [Docker management](docs/docker-management.md) |
| Databases | Private MariaDB/PostgreSQL instances, databases, users and scoped permissions | [Databases](docs/databases.md) |
| Routing | Managed Traefik routing for hosted websites | [Reverse proxy](docs/proxy.md) |
| Security | CrowdSec integration, decisions and policy controls | [Security](docs/security.md) |
| Backups | Encrypted Restic repositories, verification and guarded restore operations | [Backup and recovery](docs/backups.md) |
| Fleet & operations | Multi-server enrollment, outbound reverse tunnel, staged rollouts, upgrades and disaster recovery | [Fleet management](docs/fleet-management.md) · [Operations](docs/operations-and-upgrades.md) |

Each guide describes the implemented boundaries and remaining limitations.
Container lifecycle operations apply to verified, SysCraft-managed resources.

<details>
<summary>More of the interface</summary>

| Server monitoring | Settings on mobile |
| --- | --- |
| ![SysCraft server resource charts in dark mode](docs/brand/review/screenshots/dark-1440-server-metrics.png) | <img src="docs/brand/review/screenshots/light-390-settings.png" alt="SysCraft application settings and theme selection on mobile" width="260"> |

</details>

## Install on a server

Use a Linux **amd64 or arm64** server with root/sudo access. On Ubuntu or Debian,
the installer can install Docker Engine, Buildx and Compose from Docker's official
repository. Other distributions need those tools installed first; Compose 2.20 or
newer is required.

Point a hostname such as `panel.example.com` at the server. The default Caddy
container provides HTTPS and needs ports **80 and 443** available and reachable.
For an existing HTTPS proxy, use the external-proxy option below.

Download and run the installer:

```sh
curl -fsSL https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh | sudo sh
```

Or with wget:

```sh
wget -qO- https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh | sudo sh
```

These URLs require the canonical `affeldt28/syscraft` repository to be published.
From a local checkout, run `sudo sh install.sh` instead.

The installer prompts for the HTTPS URL, administrator email and initial password.
It then:

1. Creates private configuration, runtime and persistent service directories.
2. Checks or installs Docker, downloads the source and builds the containers.
3. Generates secrets, initializes PostgreSQL and provisions the administrator.
4. Starts the agent and console, checks readiness and starts the HTTPS proxy.
5. Installs the `syscraft` management command and records the source release.

Open your HTTPS URL and sign in. PostgreSQL stays on the private Compose network;
the console's direct port binds to `127.0.0.1:3000`. Caddy handles control-panel
HTTPS; hosted websites use the separate hosting proxy.

Application code, dependency installation, schema initialization, builds and
services run **inside containers**. The host runs shell orchestration and Docker.

### Configuration and data

| Host path | Purpose |
| --- | --- |
| `/etc/syscraft` | Private settings and secrets |
| `/var/lib/syscraft/postgres` | Control-plane PostgreSQL data |
| `/var/lib/syscraft/agent` | Agent journal and controller state |
| `/var/lib/syscraft/caddy` | HTTPS certificates and proxy state |
| `/var/lib/syscraft/backups` | Backup repositories |
| `/var/lib/syscraft/console` | Persistent development data |
| `/var/lib/syscraft/installer` | Source releases and active release link |
| `/run/syscraft` | Transient agent Unix socket |

Managed website, database and deployment data uses its corresponding directory
under `/var/lib/syscraft`. Rebuilding or stopping containers preserves bind-mounted
data. See [deployment and storage](docs/production-deployment.md).

<details>
<summary>Existing HTTPS reverse proxy</summary>

```sh
curl -fsSL https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh | sudo env SYSCRAFT_HTTPS_PROXY=external sh
```

Choose this on the first installation if ports 80/443 are already in use. Forward
the public HTTPS origin to `127.0.0.1:3000`. This option does not publish Caddy ports
on a fresh installation.

</details>

<details>
<summary>Unattended or pinned installation</summary>

Create a private, single-line password file, then run:

```sh
installer_script="$(mktemp)"
curl -fsSL https://raw.githubusercontent.com/affeldt28/syscraft/main/install.sh -o "$installer_script"
sudo env \
  SYSCRAFT_PUBLIC_URL=https://panel.example.com \
  SYSCRAFT_ADMIN_EMAIL=admin@example.com \
  SYSCRAFT_ADMIN_NAME=Administrator \
  SYSCRAFT_ADMIN_PASSWORD_FILE=/root/syscraft-admin-password \
  sh "$installer_script" --non-interactive
```

The password must contain 12–128 characters. It is sent to the setup container
through stdin and is not saved in installation settings. The supplied password
file remains under your control.

Set `SYSCRAFT_REF=<tag-or-commit>` to select a revision, and download the installer
from that same revision. The default is `main`. Set `SYSCRAFT_INSTALL_DOCKER=0`
to require an existing Docker installation. Remove the downloaded installer
when finished with `rm -f "$installer_script"`.

</details>

### Manage and update

```sh
sudo syscraft logs
sudo syscraft down
sudo syscraft up
```

Installer-managed consoles check the public GitHub repository for the latest
published stable release at startup and every six hours. Signed-in
administrators see an update notice with release notes and the host command
when they open or reload the console. Stable tags use `1.2.3` or `v1.2.3`.
Drafts and prereleases are skipped.
Checks need outbound HTTPS access to GitHub and require no GitHub credentials.

```sh
sudo syscraft check-update
# Substitute the exact tag shown by the check.
sudo syscraft update v1.2.3
```

Running `update` approves that exact release. SysCraft checks GitHub again,
downloads the tagged source, builds it in Docker and waits for the services to
become healthy. The console may briefly be unavailable during the restart.
Installations tracking a branch or commit are offered a switch to the latest
stable release because those refs cannot be ranked against a version tag.
Existing installations from before this feature can rerun the installer once
from a revision that includes the updater.

Back up configuration, data and recovery material before updating. The updater
preserves settings, secrets, accounts and data, and stops if the fresh-install
database baseline differs. Review the release notes for a manual upgrade when
the schema changes.

Source releases are retained under `/var/lib/syscraft/installer/releases`.
`current` changes after readiness checks pass and `previous` records the
earlier source release. If starting the new release fails, the installer
attempts to restart the previous application image. From a checkout,
`sh syscraft setup` provides the containerized setup workflow.

## Console layout

The signed-in console uses the [shadcn/ui sidebar-07 layout](https://ui.shadcn.com/blocks#sidebar-07)
with the sysCraft logo in the sidebar header. Use the button next to the breadcrumbs
to collapse the desktop sidebar to icons or expand it again. SysCraft remembers
your choice in the browser. On screens narrower than 768 px, the same navigation
opens in a sheet. Select a destination or press Escape to close it. Use
`Ctrl+K` or `⌘K` to open global search.

Routes rendered inside `AppShell` inherit the layout automatically. Add sidebar
destinations in `apps/console/src/components/app-shell.tsx`. The sidebar, sheet,
breadcrumbs, and separator live in `apps/console/src/components/ui/`. Shared
cards, badges, fields, dialogs, dropdown menus, and tables use primitives from that directory
through `components/shared/ui.tsx`. Use the shared components for standard
page workflows and the primitives when composing a new interface. Both use
the existing SysCraft tokens in `apps/console/src/styles/globals.css`. Style
components with Tailwind utilities in the component source. The global stylesheet
contains the shared theme, local font declarations, and Tailwind base setup.

## Development

Install Docker Engine and Compose with Watch support, then run:

```sh
sh syscraft dev
```

Open **http://127.0.0.1:3000** and create the first administrator. Later visits
require sign-in. Compose Watch synchronizes source changes; Bun, Node and Rust
stay in the container. Private PGlite state persists in
`.sysCraft/console/development` in the checkout. Development agent state, backups
and managed Docker data also live under the ignored `.sysCraft/` directory.
Production uses PostgreSQL.

| Host command | Purpose |
| --- | --- |
| `sh syscraft dev` | Start the console and agent with source watching |
| `sh syscraft build` | Build the console and Rust workspace |
| `sh syscraft lint` | Run Biome, rustfmt and Clippy |
| `sh syscraft format` | Apply Biome and rustfmt |
| `sh syscraft check-types` | Check TypeScript and Rust |
| `sh syscraft test` | Run console and Rust tests |
| `sh syscraft check` | Check identity, formatting and JavaScript/TypeScript lint |
| `sh syscraft stats --write` | Refresh lines-of-code and AI model build statistics |

Direct Bun/Cargo commands in the guides are **container commands**. Inside the
configured development container, `bun run --filter web db:generate` maintains the
single schema baseline and `bun run --filter web db:init` initializes a fresh
database. Neither command resets existing databases.

The console uses TanStack Start, React, TypeScript, Tailwind and shared Radix UI
components. The private Rust agent uses Tokio/Axum and Bollard. Bun and Turborepo
coordinate the workspaces; Biome and Cargo provide validation. The Dockerfile
pins the toolchain. See [architecture](docs/architecture.md) for trust boundaries
and [backend setup](docs/backend-foundation.md) for authentication and enrollment.

The searchable selection pattern and SVG sprite pipeline build on Company Run v2.
Icon provider attribution and license notices are retained in the source catalog;
[local font licenses](apps/console/public/fonts/README.md) remain with the assets.

## Documentation

- [Installation, deployment and storage](docs/production-deployment.md)
- [Configuration reference](docs/configuration-reference.md) and [operations, upgrades and DR](docs/operations-and-upgrades.md)
- [Fleet management](docs/fleet-management.md) and [versioning & release engineering](docs/release-engineering.md)
- [WordPress hosting](docs/hosting.md), [advanced workflows](docs/phase12-workflows.md) and [GitHub App deployments](docs/github-deployments.md)
- [Container management](docs/docker-management.md) and [database management](docs/databases.md)
- [Reverse proxy](docs/proxy.md), [security](docs/security.md) and [backup/recovery](docs/backups.md)
- [Architecture](docs/architecture.md), [backend setup](docs/backend-foundation.md) and [design system](docs/design-system.md)
- [Browser screenshots and visual review](docs/brand/review/README.md)
- [Build statistics and model attribution](docs/build-stats.md)
- [Contributing](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md) and [accessibility](ACCESSIBILITY.md)

## Build stats

<!-- BEGIN:build-stats -->
SysCraft currently comprises **105,910 lines of source code** (85,740 production + 20,170 test/verification lines across 483 source files; 125,830 tracked text lines including docs and config) over **248 commits** (~1.29B recorded tokens).

- **Languages:** 69,754 TypeScript/TSX · 30,658 Rust · 5,498 Python/SQL/Shell/CSS

| Model | Agent | Commits | Lines Added | Lines Removed | Tokens |
| --- | --- | ---: | ---: | ---: | ---: |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 117 | +65,332 | -13,482 | 207.6M |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 81 | +20,351 | -9,123 | 613.6M |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 470.7M |
| **GPT 6.3 Astra** (`gpt-6.3-astra`) | OpenAI Codex | 2 | +152 | -56 | 2.1M |

See [build statistics and model attribution](docs/build-stats.md) for contributors, the full language breakdown, and how to refresh these metrics with `sh syscraft stats --write`.
<!-- END:build-stats -->

## Brand kit

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg">
  <img src="docs/brand/logo-light.svg" alt="sysCraft wordmark and interlocking symbol" width="220">
</picture>

**SysCraft** is the product name; **sysCraft** is the wordmark. Craft Magenta
(`#D91A8C`), local Space Grotesk, Inter and JetBrains Mono form the shared identity.
The banner and application use the same official symbol and outlined wordmark.

[Brand guidelines](docs/brand/BRAND_GUIDELINES.md) · [Logos and assets](docs/brand/README.md) · [Implementation](docs/brand/IMPLEMENTATION_REPORT.md)
