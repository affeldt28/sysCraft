# Security management — Phase 9

## Current milestone

The agent exposes authenticated `GET /api/v1/security` through the existing enrolled private transport. The administrator-only console action aggregates observations by registered server. Live security screens show actual LAPI decision reads and Docker discovery hints. Demo-mode prototypes remain separate.

Discovery never adopts an installation. Matching Docker images are reported as external and read-only, including stopped containers. A renamed image, host installation or remote LAPI may not be discoverable. An unavailable Docker engine is distinct from an empty container list. No installation, proxy, firewall or SSH configuration is changed by observation.

LAPI connectivity proves only authenticated decision access. Engine health, log acquisition, middleware enforcement and AppSec remain unknown until individually verified. A decision is not evidence of an enforced HTTP block. Simulated decisions are explicitly identified.

## Optional agent-side read access

An agent administrator may set `FERRIX_CROWDSEC_LAPI_URL` to a private literal-IP origin such as `http://127.0.0.1:8080/`, and `FERRIX_CROWDSEC_BOUNCER_KEY` to a dedicated read-only bouncer key. The browser cannot choose an endpoint or receive this key. Protect the service environment and use a dedicated key rather than sharing Traefik's key. Do not publish LAPI to configure this feature.

Only RFC1918 IPv4, IPv6 unique-local and loopback origins are accepted; DNS names, public/link-local addresses, embedded credentials, queries and paths are rejected. HTTP is for an isolated internal network or loopback only; HTTPS verifies the server certificate against the system trust store. Configure a trusted private CA in that store where required. Requests ignore environment proxies, refuse redirects, time out, limit response bytes and decision count, and never return backend error bodies. Authentication failure is reported separately from an unavailable service.

This client uses the documented bouncer `X-Api-Key` capability for `GET /v1/decisions`. It has no general HTTP, shell, or cscli execution interface. Watcher credentials are a distinct future capability; bouncer keys cannot create or remove decisions.

## Metadata and secrets

Migration 0008 adds one security installation per server, versioned policy definitions, and purpose-specific encrypted credential records. External installations cannot carry desired managed state. Policy profiles are configuration, not security guarantees. Detection-only AppSec is intentionally not an available policy mode until the integration is validated.

The credential helper reuses Ferrix's existing authenticated encryption and key rotation configuration, binding each envelope to an installation and purpose. Reader, watcher and Traefik bouncer credentials cannot be substituted for one another. The current optional observation client reads its dedicated key from the agent environment; the database credential helper is foundation for subsequent managed deployment operations, not a deployment workflow yet.

## Remaining milestones

CrowdSec deployment and persistent acquisition, administrative decisions, reviewed and pinned Traefik middleware, correct client-IP integration tests, AppSec, policy application/rollback, bounded event history, notifications, hardening findings, reconciliation and recovery remain to be implemented. No route is marked protected by this milestone. Phase 8 application restores and full disaster-recovery testing also remain unfinished.

The upstream release review found CrowdSec 1.8.1 and third-party bouncer plugin 1.7.1 as stable candidates on 2026-10-24. They are not yet a verified compatible deployment pair. The plugin executes inside Traefik; review its source, failure behavior, credential handling and compatibility before enabling it. Pre-release 1.8.0-alpha is excluded from the candidate selection.

References:

- [CrowdSec LAPI authentication](https://docs.crowdsec.net/u/user_guides/lapi_mgmt/)
- [CrowdSec v1.8.1 decision model](https://github.com/crowdsecurity/crowdsec/blob/v1.8.1/pkg/models/decision.go)
- [CrowdSec releases](https://github.com/crowdsecurity/crowdsec/releases)
- [Third-party Traefik bouncer releases](https://github.com/maxlerebourg/crowdsec-bouncer-traefik-plugin/releases)

Docker management retains host-equivalent privileges. Rust memory safety does not narrow that authorization boundary. Security observation introduces no new privileged mutation capability.
