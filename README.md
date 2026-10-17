# Ferrix

A lightweight, open-source server and web hosting control panel. The current milestone
is a complete interactive UI prototype backed by simulated resources, alongside the
minimal local Rust agent. No real infrastructure management is implemented.

## Try the UI prototype

```sh
bun install
bun run --filter web dev
```

Open http://127.0.0.1:3000. The web prototype needs no agent, token, or Rust runtime.
It includes websites, containers, servers, PHP versions, databases, backups, security, activity,
notifications, and settings. Mock changes survive navigation and reset on refresh.
Only theme and sidebar preferences persist locally. See the [prototype guide](docs/ui-prototype.md)
for workflows, state architecture, verification, limitations, and future integration points.
The remaining setup below is for running the web and Rust agent together.

## Stack and structure

- `apps/web`: TanStack Start, React, strict TypeScript, Tailwind CSS, and shadcn/ui.
- `apps/agent`: Tokio/Axum HTTP service with token authentication and JSON logs.
- `apps/core`: shared Rust domain types and configuration errors.
- `packages/api-contract`: versioned TypeScript wire types and response validation.
- `packages/typescript-config`: shared strict compiler settings.
- `tooling/rust`: a private Bun workspace package that invokes Cargo at the root.

Turborepo orchestrates tasks, Bun manages JavaScript dependencies, Biome checks
JavaScript/TypeScript and formatting, and Cargo owns Rust dependencies and builds.
See [architecture](docs/architecture.md) for the trust boundary and API contract.

## Prerequisites

Install [Bun](https://bun.sh/) 1.4.2, Node.js 24 or newer, and
[Rust via rustup](https://www.rust-lang.org/tools/install). The repository pins
Rust 1.99.1 with rustfmt and Clippy in `rust-toolchain.toml`. First use downloads it.
Install the development watcher once:

```sh
cargo install cargo-watch --version 8.5.3 --locked
```

## Local setup

From the repository root:

```sh
bun install
cp .env.example .env
openssl rand -hex 32
```

Paste the generated value into `FERRIX_AGENT_TOKEN` in `.env`. Use the same token
for the web service and agent. Never commit `.env` or real credentials.
The token must be 64 lowercase hex characters; an empty or malformed token fails
startup. This validates its format, so use the generator rather than inventing one.

```sh
bun run dev
```

Open http://127.0.0.1:3000. Turbo starts the web server and cargo-watch, which
restarts the Rust agent when its sources or Cargo configuration change.
Restart `bun run dev` after changing `.env` or process environment values. The agent
listens on http://127.0.0.1:8081. Non-loopback agent bindings are rejected.
The dashboard can optionally check live agent status on the server. Simulated
resources work independently of that connection.

Configuration is loaded from root `.env`; process environment values take precedence.
The web reads `FERRIX_AGENT_URL` and `FERRIX_AGENT_TOKEN`; the agent reads
`FERRIX_AGENT_HOST`, `FERRIX_AGENT_PORT`, `FERRIX_AGENT_TOKEN`, and `RUST_LOG`.
Never prefix credentials with `VITE_`: those variables are public by convention.
The development web server also binds to loopback.

## Commands

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start both services with source watching |
| `bun run build` | Build web client/server into `apps/web/dist` and Rust into `target/debug` |
| `bun run lint` | Biome checks (including formatting/imports), rustfmt check, and Clippy |
| `bun run format` | Apply Biome and rustfmt formatting |
| `bun run check-types` | Generate route types, run TypeScript and Cargo check |
| `bun run test` | Prototype interaction/service tests, agent boundary tests, and Rust unit/API tests |
| `bun run check` | Run only the Biome checks |
| `cargo run -p ferrix-agent --locked` | Run the Rust agent independently from the root |

Web builds require no token. If an agent token is supplied, it is validated.
The CI workflow generates a temporary token; no running agent or production
services are required by its tests or build. All checks use the committed lockfiles.
Web build output is cached by Turbo. Cargo uses its own incremental build cache;
Rust Turbo caching is disabled to avoid restoring incompatible platform artifacts.
Development and formatting tasks are never cached.

Check the public health endpoint:

```sh
curl http://127.0.0.1:8081/health
```

`GET /api/v1/status` requires `Authorization: Bearer <your generated token>`.
It returns `401` with a JSON error when authentication is absent or wrong.

## Current limitations

This foundation has no Docker/systemd integration, provisioning, database,
persistent state, user management, backups, or multi-server support. The bearer
token is for local development, not production user authentication. The web server
has no user authentication and must remain local. No production hosting adapter or
deployment automation is included; the web build exports a server handler for a
future hosting adapter. The agent runs without privileged operations.

### Web icons and dropdowns

Ferrix reuses Company Run v2's searchable Radix selection pattern and SVG sprite pipeline.
All selection menus support filtering, keyboard selection, and an empty result state.

Add icon SVGs in `apps/web/other/svg-icons`, including the structured `icon-source`
comment identifying their provider and original path. Run `bun run --filter web build:icons`
to regenerate the sprite, `IconName` type, and source/license catalog. Generation also
runs before web development, builds, and type checks. Use the typed `Icon` component
in `apps/web/src/components/ui/icon.tsx`; the named exports in `icons.tsx` provide
convenient components for shared navigation definitions. Source licenses are retained
in `apps/web/other/svg-icons/licenses`.
