# WordPress hosting

SysCraft hosts WordPress through its existing signed Rust-agent operations. The console reserves a website and its hostnames, stores encrypted credentials, then queues a `website_operation` in `infrastructure_operations`. The agent records steps and component ownership in the existing durable journal. The console polls receipts and reads actual website state; submitting a job does not mean it succeeded.

## Runtime and services

The initial runtime uses the official WordPress 7.1.3 Apache image with PHP 8.3 or 8.4. Apache provides the PHP execution and HTTP layer in one container. This is simpler to operate initially than PHP-FPM plus a separate Nginx container, at the cost of coupling their lifecycle. Traefik only proxies HTTP; PHP-FPM is never published.

SysCraft's own control-plane database remains PostgreSQL (PGlite in development). WordPress requires a MySQL-compatible database: provisioning resolves a ready managed MariaDB 11.8 instance on the selected server (see [databases](databases.md)) alongside a managed Traefik HTTP router (`traefik:v3.7.15`; existing installations are preserved). Every website gets a private Docker bridge, persistent WordPress files volume, restricted database/user, application container, and unprivileged official WP-CLI helper. Shared services join the website's bridge; application containers do not share a common application network. Database ports are not published. WordPress updates require internet access; this is not an outbound network sandbox or a multi-tenant security boundary.

Only controlled official image references are accepted. Images are resolved to local content IDs before container creation; the ownership journal records their digests. Existing externally created containers, databases or volumes are not adopted. A pre-existing matching name without a matching persisted ownership record stops provisioning.

The agent's `SYSCRAFT_HOSTING_HTTP_PORT` defaults to **8080** for new hosting installations. If a proxy is already installed, WordPress URLs, health checks and the console use its actual published HTTP port. Use `http://mysite.localhost:8080` on a local Docker host, or point a real hostname at the selected server. The console machine's `.localhost` resolves to the console machine, so it cannot address a remote agent. Use the Domains tab to inspect DNS answers, observe Traefik HTTP/HTTPS routes, request Let's Encrypt HTTP-01 certificates, configure alias or cross-site redirects, and switch WordPress to HTTPS once a trusted certificate is served. See [the reverse proxy guide](proxy.md) for the full domain, ACME, certificate monitoring, and redirect workflow. Keep development HTTP ports behind a trusted network.

## Persistent model and API

The fresh-install baseline defines `websites`, `website_domains`, `website_components`, `hosting_infrastructure`, and structured operation results. Website records hold desired state, observed state, runtime configuration, creator, timestamps and deployment state. Domains are globally reserved to avoid duplicate routes. Component records associate the logical website with managed container, volume, network and database identifiers.

The existing authenticated `POST /api/v1/docker/operations` accepts a narrowly typed `website_operation` capability from the console. It is deliberately excluded from the public generic Docker action contract. `GET /api/v1/websites` and `GET /api/v1/websites/{uuid}` report observed state, health, drift, completed steps, retained data and structured WordPress inventory. Both use the existing private transport and enrollment identity checks. There is no arbitrary SQL, shell, Docker configuration or WP-CLI endpoint.

## Lifecycle and recovery

A deterministic identifier names each component. Provisioning verifies existing journal-backed components, reserves database provenance before DDL, creates the application account with privileges only on that website's database, configures declarative PHP settings, installs WordPress privately, then publishes the hostname route and verifies HTTP through Traefik. The uninstalled WordPress setup screen is not routed publicly. Steps and safe failure diagnostics are persisted. Retrying a failed deployment checks existing resources instead of creating duplicates. Ambiguous creation without a durable component record requires operator inspection; matching labels alone do not authorize adoption.

PHP configuration, CPU/memory limits, restart policy and PHP version changes explicitly recreate the application container using the same verified files volume. The new image is pulled before stopping the old container. Expect downtime. A failed replacement retains storage and database; no automatic rollback or recovery point is promised. Inspect failed operations and retry deployment after correcting the cause.

Open **PHP runtimes** to set the global PHP default for new WordPress
websites or queue a version change for selected or all deployed WordPress
websites. A project can set its own default on the project page. A version
explicitly selected in the website setup form takes precedence over both
defaults. Saving a default affects future websites only. Bulk changes use the
same runtime recreation operation as an individual website and report sites
that are already on the requested version or could not be queued.

Use **Add a PHP version** on the same page to register a branch such as
`8.5` or `9.0`. SysCraft checks both official WordPress image tags before
making the branch selectable. Added branches use the official Apache and CLI
tags for that PHP branch. The built-in branches retain their pinned images.
SysCraft checks PHP’s stable release feed daily and posts an in-app notification
for new major and minor branches and newer patches on supported branches.
The first successful check records the current releases as a baseline.
[PHP release feed](https://www.php.net/releases/branches.php) ·
[WordPress image tags](https://hub.docker.com/_/wordpress)

On a WordPress website’s **Maintenance** tab, enable its schedule and select
**Automatically refresh the WordPress container image** to check the pinned
image tag on each run. SysCraft recreates the container only when the image ID
changes. It retains the PHP version, files volume and database, and follows the
schedule’s backup requirement. WordPress core update settings remain separate.

Start/stop/restart target the application, not shared MariaDB or Traefik. Default deletion removes application/helper containers and the hostname route while retaining files, database and the private network. A completed deletion releases hostname reservations so a new website can use that hostname. Purging files or the website database requires explicit confirmation and acknowledgement that no automatic recovery point exists. The shared database service, its storage and the router are never removed with a website. Retained resources intentionally remain visible for later operator recovery; full retention and database administration belongs to later phases.

Reconciliation reports running/stopped/missing/unhealthy states and changes in resource limits, PHP version, restart policy or storage association. It does not silently repair external changes. Docker health and desired process state are separate from successful installation.

## WordPress operations and secrets

WP-CLI supports installation, version/inventory reads, core update checks and minor updates, database schema updates, plugin activation/deactivation/updates, and theme activation/updates. Plugin/theme slugs and every operation are allowlisted. The helper runs as UID/GID 33 to match the Apache files volume, drops all capabilities, has resource limits, and mounts only that site's files. The database administration command uses generated identifiers and fixed SQL; credentials go through the exec environment, not argv. The WordPress administrator password is supplied through stdin. Raw command output and credentials are not stored in operation messages.

Database administration credentials, per-site database passwords, installation passwords and WordPress salts are encrypted with the existing AES-256-GCM mechanism derived from **BETTER_AUTH_SECRET**. Preserve that secret securely along with database backups. Losing or changing it without re-encrypting records makes stored credentials unreadable. Encryption at rest does not protect against a compromised privileged host; Docker administrators can inspect container environments. The agent journal contains identifiers, safe metadata, hashes and completed steps, never those credentials. Do not enable Docker/SQL request-body logging.

WordPress dashboard file editing is disabled. PHP logs errors to stderr and suppresses browser error display. Updates alter persistent application data and require acknowledgement that this phase has no automated backup or rollback system.

## Isolated tests

`ops/testing/docker-integration.sh` requires `CI=true` and creates a dedicated nested Docker Engine. Only loopback test endpoints are published. A local Unix bridge makes it work on Linux and Docker Desktop. The harness refuses a daemon lacking the dedicated integration label or with pre-existing containers. Its trap removes only its own nested daemon and bridge. It never forwards requests to the host's Docker socket.

The real-engine tests cover Docker operations followed by WordPress/MariaDB installation, routed HTTP, plugin management, stop/start, runtime recreation with stable storage, and default retention on deletion. Browser hosting tests additionally require `SYSCRAFT_TEST_BROWSER_HOSTING=1` and an isolated loopback database named `syscraft_hosting_e2e` in `SYSCRAFT_TEST_DATABASE_URL`. They run through the same disposable Docker harness. The monitoring browser suite continues to use its independent simulator and `syscraft_e2e` database. Simulated tests do not establish real WordPress compatibility.

## References

- [Official WordPress image](https://hub.docker.com/_/wordpress)
- [Official WP-CLI image Dockerfile](https://github.com/docker-library/wordpress/blob/master/cli/php8.4/alpine/Dockerfile)
- [WP-CLI installation command](https://developer.wordpress.org/cli/commands/core/install/)
- [WP-CLI prompting and configuration](https://make.wordpress.org/cli/handbook/references/config/)
- [Traefik file routing provider](https://doc.traefik.io/traefik/reference/routing-configuration/other-providers/file/)
- [MariaDB database privileges](https://mariadb.com/docs/server/reference/sql-statements/account-management-sql-statements/grant)

## Console workflow

The live Websites section provides search, status filtering, sorting, pagination,
resource usage, server association and lifecycle actions. The creation wizard
covers the supported type, server, hostname, WordPress administrator, language,
PHP settings, resource limits and review; the details page displays the real
persisted deployment operation. Overview, domains, WordPress, logs, activity and
settings use real services. Unsupported website types remain unavailable.

WordPress controls display installed core, plugins, themes and available updates.
Settings explicitly acknowledge downtime and the absence of an automatic recovery
point before recreating a runtime. A stopped website remains stopped after a
configuration change. The delete form requires the website name and defaults to
retaining data. Unavailable agent observations are labeled stale; a process being
running does not imply that provisioning or application health has succeeded.

Website jobs waiting behind another agent operation keep their original operation
ID and encrypted payload. A busy agent does not consume the short transport retry
budget; the existing overall operation deadline still bounds waiting and execution.

## Verification summary

- Repository identity, Biome lint/formatting, `rustfmt`, `clippy`, type checks, and production build pass in CI containers.
- Automated Vitest and Cargo workspace tests pass.
- Real nested-Engine integration passes: WordPress/MariaDB installation, routed
  HTTP, core update checks, plugin activation/deactivation/update, lifecycle,
  declarative PHP configuration, stopped-state preservation and data retention.
- A deployment interrupted by an agent restart resumes using the same managed
  components. A second website receives different database credentials; a query
  against the first website's database is denied.
- The real browser workflow passes: creation wizard, deployment, plugin activation,
  runtime configuration, stop/start and deletion with retained data.
- The existing monitoring/Docker browser regression workflow also passes.
- Linux-target compilation is checked separately from the macOS development build.

## Domains and HTTPS

A deployed website can add and remove aliases, inspect public DNS, and change
its primary hostname through the operations queue. Traefik serves HTTP and
HTTPS on separately configured entry points. WordPress HTTPS cutover requires a
trusted certificate and a successful application check. The former primary can
continue serving HTTP or redirect to the new primary.

See [reverse proxy operations](proxy.md) for ACME HTTP-01, certificate monitoring,
cross-site redirects, and migration of existing managed proxies.

## Advanced hosting & developer workflows

See [advanced hosting and developer workflows](phase12-workflows.md) for
WordPress staging environments, same-server and cross-server website cloning,
provider-agnostic Git deployments and rollback, scheduled WordPress maintenance,
application environment scopes/secrets, and restricted managed file operations.
