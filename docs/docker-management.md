# Docker management

The live Containers area now deploys and manages containers, images, persistent volumes
and bridge networks across enrolled servers. Existing resources remain external and
read-only.

## Operations and UI

- Deploy wizard: target server, image, command arguments, environment, published TCP/UDP
  ports, existing managed volumes and networks, CPU/memory limits, restart policy,
  health command, custom labels and review. The agent records the resolved image identity.
- Managed containers: start, stop, restart, delete a stopped container, update CPU and
  memory limits, filtered listing and bulk actions. Changes and deletion require confirmation.
  Container deletion never removes volumes or prunes images.
- Images: repository/tag/identity/size/creation/associated containers, pull and confirmed
  deletion of unused images whose creation was recorded by this agent. Existing cached
  images cannot be adopted by pulling their tag. An image resolving to a pre-existing
  content identity also remains external. Registry images cannot be relabeled without
  changing their identity; immutable Docker image identity plus the durable provenance
  record supplies the image ownership check instead of SysCraft labels.
- Volumes: inspect metadata, create local volumes and confirm deletion of unused managed
  volumes. No filesystem browsing or host mounts.
- Networks: inspect driver/subnets/containers, create bridges using Docker IPAM, delete
  unused managed bridges and confirm connect/disconnect for managed containers.
  Default networks and networks containing external containers cannot be modified.
- Container details: overview, metrics, live logs, configuration, networks, volumes,
  redacted environment and activity. Running and health status are separate. Immutable
  configuration requires recreation; SysCraft does not silently recreate containers.
- Activity panels show actor, server, resource, timestamps, status, progress, errors and
  links to created containers. Progress indicates workflow stages, not download-byte percentages.

## Rust API

All endpoints require the existing private transport and bearer authentication.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/v1/docker/operations` | Submit or poll the exact signed, typed operation envelope |
| `GET /api/v1/docker/images` | Safe image inventory and usage metadata |
| `GET /api/v1/docker/volumes` | Safe volume inventory and usage metadata |
| `GET /api/v1/docker/networks` | Bridge/network metadata and attached containers |
| `GET /api/v1/docker/containers/{id}/logs/follow?tail=100` | Authenticated SSE log stream |

The existing container list, inspect, stats and bounded recent-log endpoints remain.
Lifecycle operations use the operation endpoint rather than separate synchronous HTTP
mutations. The discriminated request enum permits only container create/start/stop/
restart/delete/resources, image pull/delete, volume create/delete, network create/delete/
connect/disconnect. Unknown fields and raw Docker options are rejected.

The control plane signs each exact request body with a 45-second HMAC capability bound
to the enrolled server identity. The agent verifies the signature, expiry, operation ID,
resource identity, configuration and current Docker state independently. Keep server clocks
synchronized. The gateway example permits POST only to the operation endpoint.

## Persistence and recovery

The fresh-install schema baseline defines `docker_resources` and
`infrastructure_operations`. Ownership stores server identity, resource/project IDs,
actual Docker ID, name, resolved digest and deletion timestamp. Operation records store
actor, status/progress, safe error, timestamps, idempotency key, keyed request fingerprint,
lease and attempt information. Input payloads are AES-256-GCM encrypted with a key derived
from the persistent authentication secret. Browser DTOs and audit events exclude payloads.
Terminal confirmed work clears the payload. Ambiguous work retains its encrypted input
because reconciliation must submit the identical operation; resolve those records before
rotating the authentication secret. Rotate secrets only after draining the queue.

The server worker starts on live access/readiness checks and continues independently of
individual requests. Production should probe `/ready`. PostgreSQL transactional claims use
`FOR UPDATE SKIP LOCKED`, renewable claims and bounded connection retry backoff. PGlite
uses the same SQL for development. Requests are admitted transactionally with duplicate
and per-resource checks; every dispatch rechecks the actor's administrator role.

The agent atomically persists its ownership journal and operation receipts with fsync,
private permissions and a process lock. It serializes mutations per agent. A request ID
cannot be reused with a different body. Repeating an accepted request returns its receipt;
HTTP timeouts never trigger a fresh destructive operation. Docker operations have a
180-second deadline. The application bounds consecutive transport retries to five and a workflow to ten minutes.
Queued, undispatched operations can be cancelled transactionally; running Docker work is
never treated as undone by cancellation.

After an abrupt agent exit, Running receipts become Interrupted. Reconciliation inspects
actual Docker state and checks ownership before confirming a completed postcondition.
A restart whose completion cannot be proven is never repeated automatically. The UI's
“Recheck actual state” action resubmits the same identity to this reconciliation path.
Uncertain or partial results preserve resources and require manual intervention. SysCraft
performs no automatic destructive rollback, adoption, prune or orphan cleanup. A partial
creation that never reached a persisted ownership record remains protected and requires
operator inspection outside the panel. Failed, unambiguous creations release their
control-plane name reservation.

Keep `SYSCRAFT_AGENT_STATE` on persistent storage, separately for each agent. Production
setup writes `/var/lib/syscraft/agent/operations.json` by default. Give the agent account
ownership of its private parent directory. Back up the journal alongside the control-plane
DB. Losing it intentionally disables management of resources that can no longer be proven
owned. Never point two agents at the same journal. Restart safely removes only a verified
stale, owned socket while holding the journal lock; active sockets are preserved.

## Security boundaries

The console never opens a Docker socket. Only the Rust agent does. Both administrator
session checks and agent capabilities are required for mutations. The server-function boundary
requires the configured control-plane Origin and rejects cross-site POST calls before
mutation handling. Browser checks never supply authorization on their own. Containers/volumes/
networks require all three SysCraft labels, a durable provenance record, matching project and
server identity, and the actual inspected Docker identity. Labels alone cannot adopt a resource.

Container creation drops additional capabilities and enables no-new-privileges. Privileged
mode, host namespaces/networking, bind mounts, devices, arbitrary security options and
shell/exec APIs are absent from the accepted schema. A user-specified command is container
startup configuration, not access to a running container shell. Published ports listen on
all host interfaces; configure the host firewall accordingly.

Environment values are redacted by the agent, excluded from audits and cleared from queued
payloads after completion. Docker environment variables remain visible to host/Docker
administrators and are not a secret store. Logs can themselves contain application secrets;
they are streamed on demand, never persisted by SysCraft. The browser buffers at most 1,000
entries/64 KiB. Agent channels are bounded, with 16 agent streams and four streams per
administrator per console process. Streams expire after five minutes, reconnect and recheck
sessions every 30 seconds. Pausing/unmounting cancels the upstream request.

Registry credentials live only in agent environment secrets. For credential reference
`private_registry`, configure `SYSCRAFT_REGISTRY_PRIVATE_REGISTRY` as a private JSON
`DockerCredentials` object (username, password, serveraddress). Only its reference enters
the operation. Its configured `serveraddress` must match the requested image registry;
credentials cannot be forwarded to a different registry. Pull private images from Images first, then deploy using the local image.
Never commit these values or enable HTTP body logging at a gateway.

## Development and verification

`sh syscraft dev` starts the containerized console, private Rust agent, and persistent PGlite database. Set `SYSCRAFT_DOCKER_SOCKET` to a development Docker Engine Unix socket. On Docker Desktop this may be `$HOME/.docker/run/docker.sock`; the operator must explicitly configure it. The console needs no Docker group membership. Do not aim development mutations at production.

The standard containerized check commands (`sh syscraft lint`, `sh syscraft check-types`, `sh syscraft test`, `sh syscraft build`) remain unchanged. Run simulator verification inside the development container:

```sh
docker compose run --rm --no-deps development sh -c 'cargo build -p syscraft-agent --locked && cd apps/console && bun other/test-docker-operations.ts'
```

This simulator check creates private temporary sockets, its own agent and an in-memory
Engine simulator. It tests signed requests, lifecycle, limits, external ownership,
idempotency, images/storage, failed pulls, persistent receipts and SIGKILL recovery without
duplicates. It never contacts the operator's Docker daemon. Vitest additionally covers
validation, encrypted persistent claims, UI confirmation and log controls. Playwright runs
against a dedicated PostgreSQL database and this simulator, including login, deployment,
stop, confirmed deletion, redaction, live logs and disconnection.

CI also runs `bash ops/testing/docker-integration.sh` on its disposable runner. This creates
one dedicated privileged Docker-in-Docker container, a private Unix socket and an empty
nested daemon labeled `io.syscraft.integration=true`. The real-Engine test refuses an unmarked
or non-empty daemon. Cleanup removes only that test container and its temporary directory;
it never prunes or mutates existing host containers. This job exercises actual pulls,
container/volume/network lifecycle, mounted-volume protection, limits, redaction and
persistent receipts. Local execution of this CI launcher is deliberately refused.

## Deferred and verification limits

Full container recreation/rollback, arbitrary IPAM/driver configuration, adoption, registry
credential editing, a dedicated secret store, website/database provisioning, routing, TLS,
backups and terminal access remain outside this phase. Manual intervention can require an
operator when a partial result cannot be verified safely. The real-Engine CI job requires
network access to pull its dedicated test images. Simulator success is not evidence that
this separate Engine job has passed; run and review that job before production use.

## Validation recorded for this implementation

- Formatting/lint, TypeScript checks and the production build passed.
- 48 web tests and 18 Rust tests passed; Linux cross-target Clippy passed.
- The isolated Engine simulator passed lifecycle, ownership tampering, mounted-volume
  protection, stopped-container network attachment, idempotency, partial failure preservation,
  reconciliation and abrupt agent restart checks.
- Playwright passed the complete PostgreSQL-backed workflow: login, external-resource
  protection, live logs, image pull, volume/network creation, deployment with storage and
  networking, stop, confirmed deletion, preserved volume, agent disconnection and settings.
  A valid mutation payload replayed from an untrusted origin was rejected.
- Normal development startup and `/ready` passed with the existing local PGlite database.
- The real Docker Engine test is configured in CI but was not executed locally because
  Docker Desktop's Engine socket was unavailable. Phase 4's real-Engine acceptance criterion
  remains pending until that separate test passes. No production resources were mutated.
