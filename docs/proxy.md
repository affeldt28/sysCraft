# Reverse proxy implementation

### Existing infrastructure

Phase 5 owns one Traefik container and a persistent dynamic configuration directory per server. The foundation reuses the same deterministic resource IDs, private ownership journal, Docker mutation helpers, website networks, and operation queue. Existing containers are verified and reused without implicit replacement. External containers and port listeners are never stopped or adopted.

New installations use the pinned `traefik:v3.7.15` image from the actively supported 3.7 line. The 3.6 security-support period ended in August 2026; existing 3.6 installations are preserved until an explicit migration. HTTP and HTTPS entry points bind internally to 8080 and 8443. Their host ports are explicit installation settings. A separate journal-owned volume mounted at `/var/lib/traefik` provides persistent ACME storage; no private key is returned by the inspection API. Development hosting defaults to 8080 and 8443 (`SYSCRAFT_HOSTING_HTTP_PORT` and `SYSCRAFT_HOSTING_HTTPS_PORT`). WordPress canonical URLs, readiness checks and observations use the installed proxy's actual HTTP binding rather than assuming the development default. The HTTPS listener alone does not provision a certificate.

Traefik's management entry point binds to **127.0.0.1:9000 inside the container**, has no published port, and disables the dashboard. The agent reads only fixed API paths using Docker exec. Traefik has no Docker socket mount or Docker provider. Forwarded-header trust remains Traefik's secure default; arbitrary incoming forwarding headers are not trusted.

### Agent API

- `GET /api/v1/proxy/{serverId}`: authenticated inspection of the journal-owned proxy. Returns process status, image/version when observable, sanitized routers, entry-point bindings and observation availability. A missing ownership record returns `not_installed`; matching external names or labels never establish ownership.
- Existing signed `POST /api/v1/docker/operations` accepts the strict internal `proxy_operation` capability: install, start, stop, restart, migrate. The server ID, project ID and deterministic proxy resource ID must agree. The public generic Docker input does not expose this internal capability.

Control-plane commands persist encrypted payloads, reserve the resource transactionally, preserve actor-bound idempotency, serialize admission with hosting operations and write audit events. They use the existing durable queue and receipt polling. There is no second operation runner and no schema migration for this foundation.

### Dynamic website configuration

Canonical ASCII hostnames and typed Rust route/service models generate JSON-compatible YAML. Filenames derive only from validated UUIDs. On new installations, updates upload a non-provider `.pending` file into the mounted directory, preserve the live file, atomically rename the replacement, and wait for Traefik's API to report matching enabled routers and backend URLs. A failed observation restores the previous file and verifies the old routing configuration. A file write is not proof of success. The website provisioner also retains its existing HTTP-through-proxy readiness probe.

Older proxies retain their existing settings until an administrator queues a migration. The migration preserves ports and managed volumes, then verifies routing before retiring the old container.

### Console

`/proxy` lists each enrolled server's proxy state, measured version and observed router count. `/proxy/{serverId}` provides installation, lifecycle controls, observed routes, Docker logs and existing operation progress. Unknown or unavailable observations remain clearly labeled. Installation ports are validated and existing host/Docker bindings cause a conflict.

### Primary references

- [Traefik 3.7 file provider and directory watching](https://doc.traefik.io/traefik/v3.7/reference/install-configuration/providers/others/file/)
- [Traefik 3.7 API security and endpoints](https://doc.traefik.io/traefik/v3.7/reference/install-configuration/api-dashboard/)
- [Traefik 3.7 native ACME resolver](https://doc.traefik.io/traefik/v3.7/reference/install-configuration/tls/certificate-resolvers/acme/)
- [Official release history](https://github.com/traefik/traefik/releases)
- [Traefik support policy](https://doc.traefik.io/traefik/deprecation/releases/)

### Verification for the foundation

- Console: 56 tests pass, including encrypted proxy admission, actor-bound idempotency and conflicting-operation rejection.
- Rust: 33 tests pass, including private endpoint access, deterministic server/resource binding, hostname injection rejection and checking observed configuration instead of file-write success.
- Console type checking and production build pass; Biome, Rust formatting and Clippy pass.
- Disposable Docker integration passes for both generic infrastructure and WordPress hosting, including proxy inspection/version, stop/start/restart, persistent website data and agent restart recovery.
- Browser acceptance passes against real Traefik 3.7.15: proxy overview/details, measured version and hostname route, plus WordPress provisioning, plugin controls, runtime recreation, lifecycle and retained-data deletion.
- Direct proxy installation and an installed HTTP binding that differs from the development fallback are verified in the real-Docker suite.
- Interrupted proxy mutations remain conservative: uncertain outcomes require inspection rather than replaying changes or adopting resources. Broader proxy reconciliation belongs to the reliability milestone.

### Inspecting DNS

Open a website’s Domains tab and select **Inspect DNS** for a configured hostname.
SysCraft queries A, AAAA and CNAME records from the console’s DNS resolver and
stores the timestamped result. Domain admission converts internationalized names to canonical ASCII.
The configured server hostname or IP supplies the
expected addresses. Internal-only server names may have no usable DNS answer.
Resolver failures and missing records are reported by record type. A matching
address indicates DNS resolution to the configured endpoint. The Domains tab also
reports whether the managed Traefik HTTP router advertises each hostname. Domain
ownership and public reachability require independent verification.

DNS observations add a nullable field to the generated fresh-install baseline.
Use a fresh database for this pre-release schema. Existing data is never reset
automatically.


### WordPress aliases

Use **Add alias** or **Remove alias** on the Domains tab of a deployed WordPress
site. SysCraft reserves new hostnames before dispatch, checks the managed Traefik
router, and releases removed hostnames after a successful operation receipt.
Make an existing alias primary to update WordPress’s home and site URL after
verifying the Traefik route. The agent verifies the new HTTP response and restores
the previous settings on a handled failure. The previous hostname stays assigned
as an alias. A proxy with managed routing observation is required.

An interrupted update retains its hostname reservation and flags the operation
for inspection. Keep the reservation until the agent journal and Traefik route
have been reconciled.


### Configure the ACME resolver

For a fresh managed Traefik installation, select a Let’s Encrypt environment
and supply a contact email. HTTP-01 uses the public HTTP port 80 and the
managed HTTPS listener uses port 443. If another service owns those ports,
installation reports a conflict. Staging and production use separate files
inside the agent-owned certificate volume.

The proxy summary reports the resolver configuration observed in Docker.
HTTP-only installations continue to work. An installed proxy retains its
static configuration until an administrator requests a migration.
A managed HTTPS router opts a hostname into certificate requests. [Traefik ACME documentation](https://doc.traefik.io/traefik/v3.7/reference/install-configuration/tls/certificate-resolvers/acme/)


### Request a certificate for a WordPress hostname

On a deployed WordPress site, use **Request certificate** beside an assigned
public hostname. The signed domain operation adds a separate websecure
router using the managed resolver. The agent verifies the router through
Traefik and persists the hostname in its journal so route rewrites preserve it.
The route inherits the site’s applicable security middleware. **Disable TLS
route** removes the router and leaves ACME storage under Traefik’s control.

**Inspect certificate** performs a bounded, trusted TLS handshake on port 443
for public IP addresses shared by the domain and the configured server endpoint.
It reports trust and expiration per endpoint. The operation worker also checks
due domains in the background and stores the latest result. The target check
interval is one hour. Requesting a certificate keeps the current WordPress canonical URL.


### Redirect a WordPress alias

Choose **Set temporary HTTP redirect** or **Set permanent HTTP redirect** on an
assigned alias. Traefik redirects the HTTP request to the site's current
canonical hostname and scheme and preserves the path and query string. The alias must belong
to the same website. **Clear HTTP redirect** restores direct HTTP routing for
the alias. HTTPS requests continue to use their own routers.

The agent verifies each redirect router and its middleware before accepting the
configuration. It preserves the site's security middleware. Promoting a
redirected alias removes its redirect and retargets other aliases to the new
primary. Choose whether to keep serving the former primary over HTTP, redirect
it temporarily, or redirect it permanently. The agent applies the selected
redirect after verifying the WordPress canonical URL. A failed change restores
the previous routing configuration.


### Switch the WordPress primary to HTTPS

Once Traefik serves a trusted certificate for the primary hostname, select
**Use HTTPS for WordPress**. The agent verifies the certificate against the
managed proxy from the WordPress container, updates the home and site URL, and
checks the HTTPS response before enabling temporary HTTP-to-HTTPS redirects.
The agent restores the old settings and routes on a handled failure.

Use **Use HTTP for WordPress** to reverse the transition before removing the
primary TLS route. Promoting an alias on an HTTPS site requires that the alias
already has a configured TLS route and a trusted certificate. Interrupted
changes may require agent and WordPress inspection.

The disposable Docker acceptance test checks WordPress HTTPS cutover, including
rejection of an untrusted certificate, the HTTP redirect and a return to HTTP.
It also runs the same managed Traefik configuration against a private Pebble
ACME service to check HTTP-01 issuance, a trusted WordPress request and renewal
from the persisted ACME store after restart. The test uses a short-lived leaf
and verifies that Traefik serves a new certificate serial after restarting.


### Migrate an installed managed proxy

Use **Migrate Traefik** on a running proxy when routing observation is missing
or an ACME resolver can be added on its existing ports 80 and 443. Migration
keeps the existing port bindings, managed mounts and website networks. The
agent stops the old proxy before starting the replacement and restores it on
a handled failure. Reconciliation can roll back an interrupted migration
when the previous proxy remains in the agent journal.

### Redirect to another website

Choose a healthy website on the same managed server as the redirect
destination. The alias uses the destination's canonical scheme and hostname.
The target primary cannot be deleted or changed while a cross-site redirect
references it. Clear the source redirect before changing the destination.
