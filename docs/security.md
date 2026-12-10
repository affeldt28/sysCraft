# Security management

Managed CrowdSec installation, IP decisions, Traefik enforcement, AppSec, reviewed policy application, crash/volume recovery, operational security alerts, native observations, container findings, and CI security integration are implemented and verified.

## Architecture and ownership

Each registered server has an independent CrowdSec installation, persistent configuration/database volumes, private LAPI, shared access-log volume and Traefik middleware. CrowdSec runs without published LAPI/AppSec ports, host log mounts or the Docker socket. The console uses the enrolled private agent transport; browsers never contact LAPI. Discovered external installations remain read-only and are never adopted automatically. Image discovery is a hint, not comprehensive host discovery.

Privileged writes use signed, resource-bound `security_operation` capabilities through the existing operation queue. The supported commands are installation, configuration, bounded manual blocking, removal of a journal-owned manual decision, bouncer-key rotation, and explicit recovery of interrupted security work. There is no arbitrary shell, HTTP endpoint or cscli command supplied by a browser. Administrative CLI calls use fixed supported operations and bounded output. Docker authorization still grants host-equivalent privileges; Rust does not eliminate that boundary.

CrowdSec 1.8.1, Traefik 3.7.15 and the third-party maxlerebourg bouncer 1.7.1 are pinned. The plugin runs inside Traefik and shares important configuration/cache across instances. SysCraft therefore uses one shared middleware per server; route assignment and explicit exclusions select which managed websites use it. AppSec and failure behavior are shared by those routes. This does not provide independent per-website WAF rule configurations.

## Installation and policy application

Install from Security → Settings. Installation creates persistent private services but does not itself enable route enforcement. A pre-existing CrowdSec image or known host installation prevents implicit adoption. Policy changes require selecting a managed server, reviewing the proposed configuration diff, confirming the server name and acknowledging service restarts/recovery access.

Basic, Standard and Strict presets fill a reviewable proposal; they are not security guarantees. Custom settings include IP remediation, AppSec disabled/blocking, explicit failure behavior, response headers, rate limits, trusted forwarding proxies and separate network control layers. Detection-only AppSec is not exposed as a general mode.

Configuration saves the previous middleware, website route files and acquisition/parser files in the private durable agent journal before mutation. A replacement proxy retains owned route/certificate volumes, resource limits, restart policy, static options, environment and verified website network attachments. The previous proxy is retained until middleware/routes load successfully. Failed application restores the saved proxy and files. A failed or interrupted operation requires explicit recovery when its outcome is uncertain. Recovery verifies restored routers/services are enabled and removed managed middleware has disappeared from Traefik before clearing its durable rollback snapshots. An unavailable or rejected reload keeps those snapshots for a retry. Recovery touches only journal-owned resources and fixed managed filenames; it does not delete unknown CrowdSec decisions.

## Client identity and network layers

Traefik strips untrusted forwarding headers and trusts only configured proxy networks. The pinned bouncer and managed CrowdSec enrichment select the last untrusted hop from the trusted forwarded chain, with socket-address fallback. Never enable insecure trust for all forwarding headers. CDN operators must review and configure the provider's verified source networks; a provider-specific HTTP header alone proves no identity.

These controls have different purposes:

- Trusted proxy networks determine which sources may supply client identity.
- Detection exceptions suppress new HTTP detections; they do not remove existing decisions.
- Remediation exclusions bypass both IP decision checks and AppSec in the selected plugin.
- Route access restrictions deny clients outside their listed networks.
- Administration networks cause SysCraft to refuse overlapping manual bans. They are a guard, not a complete lockout-prevention mechanism.

IP/CIDR inputs are normalized and checked for overlaps. Broad manual bans require an additional acknowledgement. Decisions are bounded in duration. Removal is limited to the exact SysCraft operation/scenario recorded by that server's agent.

## Failure behavior and observations

Fail closed enables startup blocking and denies affected traffic when decision synchronization or AppSec fails according to the pinned plugin's settings. Fail open favors availability; cached bans can remain. AppSec unreadable bodies are denied; inspection is limited to 10 MiB. Validate application uploads and large request requirements before enabling it.

The dashboard distinguishes native alerts, active decisions and measured AppSec counters. A decision is not a blocked HTTP request. Loaded middleware and attached routes are configuration evidence, not proof of enforcement or working credentials. Observations compare desired middleware files and website assignments with owned live configuration. Native acquisition/parser counters report processing since the engine's current metrics lifetime. Missing counters stay unknown; they are not zero. AppSec status checks the exact managed acquisition configuration and the engine’s local wildcard listener. It distinguishes configuration drift, an absent listener and unavailable observations, and groups component warnings by server. Existing component warnings remain active when a later observation is unavailable; missing data is not evidence of recovery. “Listening” does not prove that Traefik can reach AppSec or that inspection works end to end; counters do not prove current reachability.

The private agent API includes authenticated external discovery, per-server managed observations and bounded container-hardening findings. Findings cover privileged mode, host access, socket mounts, capabilities, limits and runtime defaults. They are advisory and never automatically alter an application.

Native alerts are projected without raw request context, headers, cookies or bodies. The baseline schema tracks deduplicated event history and distinguishes manual decisions from detections; manual decisions are excluded from detection trends. SysCraft retains at most 10,000 events per server for 30 days, displays the latest 500, and polls once a minute while the control-plane service is running. CrowdSec remains authoritative. Offline capture gaps are possible. Security integration warnings reuse the existing notification screens/bell, grouped by server/component with a 30-minute reminder cooldown; individual blocked requests do not notify. Read status is shared by administrators. Agent HTTP enrollment, heartbeat, and tunnel endpoints are protected by bounded fixed-window rate limiters returning HTTP `429` with `Retry-After`.

## Logs and credentials

Access logs drop request headers except User-Agent, authentication usernames and query parameters. An agent-local maintenance task checks managed logs every 15 seconds, rotates at 64 MiB and retains one previous file, using Traefik's supported USR1 reopen. This is a rotation threshold, not a hard disk quota; traffic between checks and an unavailable agent can exceed it. Rotation failures generate safe agent warnings. Docker output and CrowdSec native retention also need operational disk monitoring.

Managed bouncer-key rotation is available after route protection is configured. The agent authenticates the new key, checks that the previous key is rejected, restarts Traefik, and waits for a new pull from the pinned bouncer. Only the reserved `syscraft` registration and its native auto-created children are replaced; unrelated bouncers remain intact. The encrypted control-plane credential changes only after the agent's durable success receipt. Recovery intent contains no key material and supports restoring the previous credential after an interrupted change. CrowdSec and Traefik restart during rotation, so use a maintenance window appropriate to the selected failure behavior.

New installations register the bouncer without a bootstrap key in the container environment. Older managed containers can retain a revoked bootstrap value in immutable Docker configuration. Normal restarts preserve the current `syscraft` registration; an empty-state disaster recovery must recreate that service without the old bootstrap setting and verify revocation before exposing traffic.

Drain active infrastructure operations before restarting an agent for credential changes. Agent transport credentials support an operator-controlled deployment rotation. Set a new primary `SYSCRAFT_AGENT_TOKEN`, the previous token in `SYSCRAFT_AGENT_PREVIOUS_TOKEN`, and an absolute Unix-seconds deadline in `SYSCRAFT_AGENT_PREVIOUS_TOKEN_EXPIRES_AT`, at most 30 minutes ahead. Restart the agent, update the control plane's enrolled token environment, verify private reads and a scoped operation, then remove the previous-token settings. Both bearer authentication and signed capabilities honor the same deadline; operation signatures still have their separate 60-second maximum lifetime. Expired previous-token settings cannot authenticate and do not disable the current credential after a restart. For immediate revocation, deploy without overlap. Keep these values in protected deployment configuration; no browser action returns them. Deployment tooling must retain the operator audit record; SysCraft does not infer who edited environment secrets.

Credentials are encrypted with SysCraft's authenticated envelope/keyring, bound to installation and capability. Queued capabilities containing keys are encrypted; browser DTOs, policy files and audit metadata contain no key material. Traefik reads its dedicated key from a root-only file, and LAPI reads write `cscli` checks against a root-only temporary key file rather than passing keys on process command lines (with initial bouncer registration reusing `cscli bouncers add` where CrowdSec's pinned CLI requires `--key`). CrowdSec uses supported local administration for writes; a bouncer key alone only grants decision reads. Do not substitute reader, watcher and remediation credentials.

Optional external read-only observation accepts `SYSCRAFT_CROWDSEC_LAPI_URL` with a dedicated `SYSCRAFT_CROWDSEC_BOUNCER_KEY`. It permits only private literal IP origins, rejects redirects and ambient proxies, verifies HTTPS certificates, and bounds requests. Public/link-local/DNS origins, credentials in URLs, arbitrary paths and queries are rejected.

## Recovery and backups

Keep the private agent journal, CrowdSec configuration/data volumes, Traefik routes/certificates, encrypted credential metadata and the control-plane encryption keyring together in the recovery plan. The control-configuration backup bundle includes installation definitions, policies and encrypted credential references. It does not by itself capture CrowdSec volume contents or provide an automatic application restore.

For an interrupted policy operation, keep independent server console access, inspect the operation and observed route state, then use the security recovery control for that exact failed operation. Recovery restores the saved configuration and may restart managed services. Do not clear intervention flags or replace external services to bypass a failed ownership check.

For full disaster recovery, restore into an isolated engine first: recover the private agent journal and matching volume data, restore control-plane metadata and its keyring, inspect ownership, confirm the intended policy, verify LAPI authentication, acquisition counters and middleware assignments, then test a short-lived manual decision against a disposable route and remove it. Validate a safe AppSec rule and normal application workflows before exposing traffic. A lost keyring prevents decrypting credentials. Regeneration/rotation must use a dedicated supported workflow, not edits to ordinary metadata.

## Verification and outstanding acceptance work

The disposable nested-engine tests cover private installation, manual ban/removal, real WordPress deployment/login/admin/REST pages, a one-MiB form, PNG media upload, AppSec in-band blocking and out-of-band detection, spoofed forwarding rejection, trusted multi-hop IPv6 enforcement, proxy restart, log rotation, failed-policy rollback and explicit recovery, CrowdSec crash recovery, invalid bouncer credential rejection, Rust agent journal restart recovery, and CrowdSec persistent volume recovery. A real-Docker Playwright flow covers installation, manual decisions, reviewed website policy assignment, AppSec blocking, persisted settings and continued WordPress management. Tests never send security probes to public or production services. The default Rust suite skips tests requiring disposable infrastructure; run them through `CI=true bash ops/testing/security.sh` with the documented test images available (and automated in the `security-integration` job of `.github/workflows/ci.yml`).

Operational notifications cover CrowdSec unavailable, LAPI unavailable, AppSec unavailable, enforcement disabled, missing log acquisition, policy deployment failures, agent authentication rejection, middleware/route drift, and repeated security integration failures with per-server grouping and a 30-minute cooldown. SSH/system/application log acquisition is not enabled by this implementation.

References:

- [CrowdSec LAPI authentication](https://docs.crowdsec.net/u/user_guides/lapi_mgmt/)
- [CrowdSec AppSec setup](https://docs.crowdsec.net/docs/appsec/quickstart/traefik/)
- [Pinned bouncer configuration and shared-instance constraints](https://github.com/maxlerebourg/crowdsec-bouncer-traefik-plugin/tree/v1.7.1)
- [Pinned Traefik logging and USR1 rotation](https://github.com/traefik/traefik/blob/v3.7.15/docs/content/reference/install-configuration/observability/logs-and-accesslogs.md)
