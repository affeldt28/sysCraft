# Architecture

The browser talks only to TanStack Start. Live server functions validate administrator
sessions, authorize requests, validate input, use Drizzle/PostgreSQL for application state,
and query operator-enrolled Rust agents. Demo mode uses the original in-memory services.
No failed live request falls back to simulated data.

The Rust agent is the infrastructure boundary. It exposes a versioned, authenticated,
read-only API over a restricted Unix socket. It samples host metrics with sysinfo,
queries Docker with Bollard, and queries a fixed systemd allowlist through zbus on Linux.
It does not execute commands, provision infrastructure, or expose arbitrary files.
Remote enrollment requires a private mTLS gateway in front of the Unix socket.

PostgreSQL stores administrator sessions, server registrations, connection status,
limited historical samples, audit events and application preferences. Agent credentials
remain in operator-controlled environment/secret files rather than database columns.
Production migrations and initial administrator setup are explicit commands. Managed local development uses persistent PGlite, automatic development migrations and a first-run administrator form.

`packages/api-contract` provides the v1 runtime schemas and TypeScript wire types.
`apps/core` contains Rust shared domain types. TanStack Query supplies foreground
refresh, bounded caching and invalidation. Container providers implement the same
interface for real queries and explicitly simulated previews/tests.

See [the backend foundation guide](backend-foundation.md) for API endpoints, schema,
transport enrollment, security boundaries, setup, testing and current limitations.
The [prototype guide](ui-prototype.md) describes the original demo workflows.
