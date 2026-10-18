# Architecture

The browser talks only to TanStack Start. Live server functions validate administrator
sessions, authorize requests, validate input, use Drizzle/PostgreSQL for application state,
and query operator-enrolled Rust agents. Demo mode uses the original in-memory services.
No failed live request falls back to simulated data.

The Rust agent is the infrastructure boundary. It exposes a versioned, authenticated,
API over a restricted Unix socket. Read requests use bearer authentication; mutations
add signed operation-specific capabilities and persistent ownership checks. It samples host metrics with sysinfo,
queries Docker with Bollard, and queries a fixed systemd allowlist through zbus on Linux.
It creates and manages restricted Docker resources through typed, journaled operations.
It does not expose arbitrary command execution or host files.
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

See [Docker management](docker-management.md) for the persistent operation worker,
agent journal, reconciliation, resource ownership and live log streaming.
