# Advanced Hosting & Developer Workflows

SysCraft extends managed WordPress and containerized web hosting with six integrated operational workflows built on the existing PostgreSQL control plane, persistent `infrastructure_operations` queue, Traefik dynamic routing, Restic backup repositories, and the private Rust agent (`syscraft-agent`).

---

## 1. WordPress Staging Environments

A WordPress staging environment (`/websites/$websiteId/staging`) is a first-class managed website linked to its production source via `websites.source_website_id` and `websites.environment_kind = 'staging'`.

- **Isolation:** Staging allocates its own persistent files volume, isolated MariaDB database and user account, random application credentials, and independent container lifecycle. Staging never writes directly to production files or the production database.
- **Safety configuration:** New staging sites apply explicit WordPress safety controls (`wp-config` / MU-plugin toggles) to set `WP_ENVIRONMENT_TYPE=staging`, optionally block outbound mail, disable WP-Cron, and block outgoing non-essential webhooks/HTTP requests.
- **Access protection:** Traefik routes on staging support HTTP Basic authentication (`{SHA}` htpasswd entry), CIDR IP allowlisting, and `X-Robots-Tag: noindex, nofollow` headers via `WebsiteRouteProtection`.
- **Refresh & guarded promotion:** Operators can refresh staging from production (files only, database only, or files and database) and promote staging changes back to production. Promotion is full-replacement (not schema merge), requires a recent succeeded production backup within the verification window, production domain confirmation, and explicit overwrite acknowledgement.

---

## 2. Website Cloning

Website cloning (`/websites/$websiteId/clone`) supports duplicating a managed website to:

- **Same server:** Captures a consistent snapshot and restores files and database into newly provisioned isolated resources on the same host.
- **Another managed server:** Stages an encrypted portable transfer using the existing Restic S3 backup repository infrastructure (`Session::open_portable`) so source database ports remain private and unpublished. An initial export operation runs on the source host, and a `Waiting` cross-server import operation triggers automatically upon export completion (`finishCrossServerCloneExport`).

---

## 3. Git-Based Deployments & Rollback

SysCraft provides provider-agnostic Git deployments (`/deployments` and `/websites/$websiteId/deployments`) without requiring GitHub App registration:

- **Repository sources:** Supports public and private repositories via standard `https://`, `ssh://`, or `git@host:path` URLs. Disallows local/SSRF schemes (`file://`, `ext::`, `fd::`, `git://`, `http://`), private/loopback IPs, embedded URL credentials, and flag-like URL arguments.
- **Encrypted credentials:** Access tokens (`https_token`) and SSH private keys (`ssh_key`, with optional `known_hosts`) are envelope-encrypted at rest (`git_credentials`) using AES-256-GCM derived from `BETTER_AUTH_SECRET`. Plaintext tokens and keys are omitted from public DTOs and audit records and scrubbed from persisted build log excerpts (`<= 64 KiB`).
- **Isolated builds & cutover:**
  - Checkout runs inside an ephemeral `alpine/git:2.47.2` container with `CapDrop: ALL`, `no-new-privileges:true`, CPU/memory/PID caps, and `GIT_TERMINAL_PROMPT=0`.
  - **Static strategy:** Builds inside an isolated builder container and serves the verified build output through `nginx:1.27-alpine`.
  - **Dockerfile strategy:** Validates canonical relative `root_directory` and `dockerfile_path` boundaries and builds an image tagged `syscraft-git-<site_id>:<deployment_prefix>`.
  - New container revisions are started and health-checked on the private website network before switching the Traefik backend target (`backend_target`). Failed builds or failed health checks leave the previously active revision serving live traffic untouched.
- **Rollback limitations:** Selecting a previously succeeded revision (`rollbackGitDeployment`) rolls back the **container image artifact only** after verifying image presence and health. It requires explicit operator acknowledgement (`acknowledgeDatabaseUnchanged: true`) that database schema migrations and persistent volume writes are not automatically reverted.

---

## 4. Scheduled WordPress Maintenance

Scheduled maintenance (`/maintenance`, `/maintenance/schedules`, `/maintenance/history`, and `/websites/$websiteId/maintenance`) automates WordPress core checks and minor core updates:

- **Per-component policies:** Separate `manual`, `notify`, or `auto` policies for WordPress core, plugins, and themes (`maintenance_policies`), scheduled with 5-field cron expressions evaluated against an IANA timezone (`parseBackupCron` / `nextBackupRun`).
- **Operation locking:** Before starting scheduled or manual maintenance, `pg_advisory_xact_lock(4711823)` inspects active/waiting `infrastructure_operations` on the website. If a deploy, clone, restore, staging sync, backup, or configuration change is active, scheduled maintenance records a `Skipped` run rather than colliding.
- **Backup prerequisite:** When `requireBackup` is enabled, automatic updates verify a completed `backup_runs` record exists within `backupMaxAgeHours`; missing backups record a `Failed` run and emit a persistent warning in `system_notifications`.
- **Notifications:** Failed maintenance operations and newly detected updates (when configured for `notify`) emit persistent alerts surfaced in `/notifications` alongside security integration warnings.

---

## 5. Application Environments

Application environments (`/websites/$websiteId/environments`) manage `production`, `staging`, and `development` configuration scopes (`website_environments` and `website_environment_variables`):

- Tracks per-environment associated domains, CPU core and memory limits, access restrictions (`public`, `basic_auth`, `ip_allowlist`, `basic_auth_and_ip`), optional Git branch overrides, and environment variables.
- Variables marked as **Secret** are encrypted with envelope encryption (`environment-secrets.ts`); plaintext values are never stored alongside plain variables, never returned in list APIs, and never written to audit events (only key names and SHA-256 fingerprint prefixes are exposed).
- Configuration or variable edits set `pendingRestart = true` until the operator triggers **Apply & restart runtime**, which enqueues a tracked `git_deploy` or `website_configure` operation.

---

## 6. Restricted Managed Website File Management

The Websites file manager (`/websites/$websiteId/files`) provides bounded file operations strictly confined to SysCraft-managed website storage:

- **Confinement & symlink defense:** The agent verifies website ownership in its persisted journal, rejects non-UUID or deleted sites, validates relative paths (blocking `/`, `\`, `..`, `.`, NUL bytes, and control characters), walks every directory component with `symlink_metadata` to forbid symlink traversal, and opens files on Unix with `O_NOFOLLOW`. Cross-website paths and host filesystem paths outside the website root are rejected.
- **Safety & limits:** Directory listings cap at 500 entries and hide symlinks. UTF-8 text reads and edits are bounded to **512 KiB** (`write_text`) and use file `etag` (`size:mtime`) conflict detection to reject stale overwrites. Binary upload/download operations (`upload_base64` / `download`) are bounded to **1 MiB** so requests and responses stay cleanly inside direct and tunneled agent limits.
- **WordPress protections:** Writes preserve `33:33` (`www-data`) ownership when parent directories are owned by `www-data`, and modifications/renames/deletions targeting `wp-config.php`, `.htaccess`, or `.user.ini` require explicit acknowledgement (`allowSensitiveConfig: true`).
