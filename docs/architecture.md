# Architecture

## Control plane and execution plane

The TanStack Start app is the TypeScript control plane. It renders the dashboard,
provides the application shell and theme preference, and calls the agent from a
server function. The browser only receives a connection state and non-secret agent
metadata. There is no browser-to-agent request and no separate API service.

The Rust agent in `apps/agent` is the execution plane. In this milestone it only validates
configuration, serves health/status, emits structured JSON startup/shutdown logs,
and drains HTTP connections on Ctrl+C or SIGTERM. It binds exclusively to a loopback
IP. It has no process execution or infrastructure management routes.

`ferrix-core` in `apps/core` owns shared Rust types/errors. `@ferrix/api-contract` defines the v1
wire types and runtime response guard. The small contract is deliberately maintained
in both languages rather than introducing a code generation toolchain. Rust API
integration tests and TypeScript client tests assert the wire shape. Change both
contracts and tests together; breaking changes require a new API version.

## API v1

| Endpoint | Authentication | Response |
| --- | --- | --- |
| `GET /health` | Public | `{ "status": "healthy", "service": "ferrix-agent", "version": "0.1.0" }` |
| `GET /api/v1/status` | Bearer token | Health fields plus `"api_version": "v1"` |

The actual version is compiled from Cargo package metadata. Public health only
indicates process availability and does not reveal configuration or credentials.
Errors use `{ "error": { "code": "unauthorized", "message": "..." } }`.
Unknown paths and unsupported methods return JSON errors as well.
Status and error responses use `Cache-Control: no-store`.

The agent and optional live web-to-agent check require a token generated with
`openssl rand -hex 32`. The web prototype itself requires no credentials. The agent
compares it in constant time and never silently disables authentication.
No CORS policy is needed because browser requests do not contact the agent.

## Server boundary

The dashboard’s optional live-status action invokes a TanStack Start server function. Its implementation
imports the agent client on the server, reads server environment configuration,
and sends the bearer token to the configured endpoint. When supplied, startup validates the URL
and token. Missing credentials leave live status unavailable without blocking the prototype. The client refuses redirects to prevent forwarding credentials to another
endpoint and aborts requests after three seconds. The runtime contract guard
rejects malformed or incompatible responses.

- `Connected`: a valid v1 response was received.
- `Unauthorized`: the agent returned HTTP 401 or 403.
- `Unavailable`: network failure, timeout, another HTTP failure, or invalid response.

Configuration failures fail startup instead of appearing as connectivity failures.
Credentials and internal error details are never returned to the browser.
The configuration is trusted administrator input. Keep the web service on loopback
until user authentication exists. Do not use this development boundary over an
untrusted network. Future transports (Unix sockets or mutual TLS) can replace the
server-side client without changing dashboard components or the public wire types.

## Build and development

Bun workspaces cover apps, packages, and `tooling/rust`. Existing Turbo build/dev/
type-check orchestration is extended with lint, format, and test tasks. The Rust
wrapper changes to the repository root before invoking Cargo; Cargo remains the
only authority for the Rust workspace and its lockfile. Rust builds use Cargo's
local incremental cache; Turbo caches web outputs only. Root Biome checks include
configuration and shared packages. Generated route trees and build outputs are ignored.

The root `.env` is shared for local development and is ignored by Git. CI generates
an ephemeral token, runs locked dependency installation, lint/format checks, type
checks, isolated tests, and builds. It needs no infrastructure services. Production
adapters, deployment, persistence, privileged actions, and user authentication are
outside this milestone.

## Phase 2 prototype

The web app now includes simulated resource management independent of the Rust
agent. A provider-scoped typed mock service supplies immutable snapshots and
mutations to every feature. No resource mutation calls the agent or any external
service. Only the optional live status action uses the existing server boundary.
See [UI prototype](ui-prototype.md) for the routes, state lifetime, shared components,
validation, verification, limitations, and future API adapter boundary.
