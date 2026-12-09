# Multi-Server Fleet Management — Phase 10

SysCraft supports three agent connectivity models while preserving single-server local installations:

1. **Local private Unix socket (`local`)**: Default single-server transport over `/run/syscraft/agent.sock` with bearer auth and signed operation capabilities.
2. **Private mTLS gateway (`SYSCRAFT_AGENTS`)**: Operator-enrolled HTTPS mTLS proxy using `ops/agent-gateway.nginx.conf` with strict per-route HTTP method and body-size restrictions (`POST` limited to `/api/v1/docker/operations` [64 KiB], `/api/v1/databases/probe` [4 KiB], and `/api/v1/databases/catalog` [4 KiB]; `GET` limited to documented read endpoints and SSE container log streaming).
3. **Agent-initiated outbound remote connectivity (`remote:<serverId>`)**: Preferred for remote servers behind NAT or private networks without exposing public agent management ports.

## Secure Agent Enrollment

Administrators enroll remote agents from **Servers → Register server** (`/servers/new`):

1. Generate a short-lived (5–60 minutes), single-use enrollment token scoped to the target server name, optional expected hostname, optional server group, and initial labels.
2. SysCraft stores only the SHA-256 hash (`agent_enrollments.token_hash`), never the plaintext token.
3. Run `syscraft-agent` on the remote host with `SYSCRAFT_CONTROL_PLANE_URL` and `SYSCRAFT_ENROLLMENT_TOKEN` (and optional `SYSCRAFT_CONTROL_PLANE_CA` / `SYSCRAFT_CONTROL_PLANE_CLIENT_PEM`).
4. The agent generates or loads a persistent cryptographic identity (`syscraft-agent-<hex>`), submits its capabilities and protocol version (`v1`) to `POST /api/agent/enroll`, receives a long-lived 90-day credential, and persists it atomically at mode `0600` (`remote-credentials.json`).
5. Control-plane copies of remote agent credentials are encrypted at rest with SysCraft's authenticated AES-256-GCM keyring (`agent_credentials`), bound to `serverId` and `agentIdentity`.

## Outbound Connectivity, Heartbeats & Credential Lifecycle

- Every outbound agent request (`POST /api/agent/heartbeat`, `GET /api/agent/tunnel`, `POST /api/agent/tunnel`) requires Bearer authentication, cryptographic identity (`X-SysCraft-Agent-Id`), and a 60-second replay-bounded HMAC-SHA256 request signature (`X-SysCraft-Timestamp`, `X-SysCraft-Signature`).
- Incoming reverse-tunnel requests are validated and dispatched in-process against the agent's existing Axum router, preserving all Bearer, signed capability (`X-SysCraft-Expires`, `X-SysCraft-Capability`), and ownership-journal checks across Docker, WordPress, Traefik, Databases, Backups, and Security.
- Disconnected agents reconnect automatically with bounded exponential backoff (`1s → 2s → 4s → 8s → 16s → 30s`). On reconnection, unfinished operations are reconciled conservatively: stale running operations are flagged for manual inspection rather than blindly replayed.
- **Credential rotation**: Rotating a server credential enters a 30-minute overlap window (`rotating`). The control plane keeps dispatching over the previous credential until the agent receives the rotated token in its next heartbeat response, persists it with mode `0600`, and authenticates with the new token—at which point the previous credential is immediately invalidated.
- **Revocation & re-enrollment**: Revoking an agent credential immediately disconnects its active tunnel session and marks the server `Offline`. A lost agent identity can be replaced explicitly using a scoped re-enrollment token targeting that server ID.

## Server Groups, Labels & Fleet Monitoring

- **Server groups** (`server_groups`, `server_group_members`): Create, rename, assign/remove members, and delete empty groups (deleting a non-empty group is rejected with `conflict`).
- **Server labels** (`server_labels`): Validated `key=value` pairs (e.g., `environment=production`, `region=eu-central`, `role=wordpress`, `storage=ssd`) used for filtering and placement constraints, never for authorization.
- **Fleet monitoring**: Aggregates real agent telemetry across servers, explicitly distinguishing `Online`, `Offline`, `Degraded`, `Stale`, and `Unknown`. Missing telemetry is reported as unavailable and never treated as zero capacity.

## Workload Placement

The placement engine supports `manual`, `assisted`, and `automatic` modes for new workloads (`wordpress`, `database`, `container`). It evaluates:

- Online status and verified Docker availability
- Required agent capabilities
- Group membership and label selectors
- Available CPU cores, free memory, and free storage minus active unexpired `placement_reservations`

`reservePlacement` serializes concurrent reservations inside a PostgreSQL transaction (`pg_advisory_xact_lock`) so simultaneous provisioning requests cannot double-book capacity. Existing workloads are never migrated automatically.

## Fleet Operations & Verified Agent Updates

Fleet operations (`fleet_operations` and `fleet_operation_targets`) track parent/child progress across multiple selected servers with bounded concurrency and rollout strategies (`staggered`, `canary`, `parallel`):

- Supported operations: `reconcile_status`, `proxy_check`, `security_sync`, `rotate_credentials`, and `agent_update`. Unrestricted bulk deletion is intentionally excluded.
- **Partial failure reporting**: Parent status reports `Succeeded` only when every target succeeds, `PartiallyFailed` when some targets succeed and others fail/skip, and `Failed` when no target succeeds. Pending targets can be cancelled safely.
- **Verified updates**: `agent_update` requires a signed release manifest verified with `SYSCRAFT_AGENT_RELEASE_SIGNING_KEY` (SHA-256 digest, version, architecture, and `v1` protocol compatibility). Arbitrary update URLs are rejected. Multiple `environment=production` servers default to serial concurrency (`1`) unless explicitly overridden.

## Verification & Known Limitations

- Console unit & PGlite integration suite: `apps/console/src/lib/server/fleet.test.ts`, `apps/console/src/lib/server/mtls.test.ts`, and `apps/console/src/features/fleet.test.tsx`.
- Rust agent remote tests: `cargo test --locked -p syscraft-agent remote::`.
- Live two-agent Rust acceptance test: `apps/console/other/test-fleet-agents.ts` (run in CI), exercising two independent compiled `syscraft-agent` binaries through enrollment, `0600` credential persistence, outbound tunnel queries, simultaneous local Unix socket operation, reconnection, live rotation, revocation, and parent/child fleet operations.
- **Known limitations**:
  - Live SSE container log streaming (`/api/docker/logs`) requires direct Unix or mTLS transport and explicitly returns `unsupported_operation` on outbound long-poll tunnels; snapshot log reads (`/logs?tail=...`) work over all transports.
  - Controlled binary replacement of remote agent executables remains coordinated with the host's container/package deployment mechanism; the control plane verifies release authenticity, protocol compatibility, rollout order, and post-update agent health.
