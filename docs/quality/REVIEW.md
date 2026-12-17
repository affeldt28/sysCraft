# SysCraft — Quality, Maintainability & UX Review Record

## 1. Baseline & Execution Constraints

- **Baseline commit:** `cd2e4918e047fe0b82779d36b1b093224b433f6f` (`main`)
- **Version / Tag:** `1.0.0-rc.3` (prerelease)
- **Working tree at start:** Clean
- **Execution environment:** Containerized (`sh syscraft ...` / `docker compose run --rm --no-deps development ...`)
- **Baseline validation:**
  - `sh syscraft check` — Passed (`0` identity references; `402` Biome files checked)
  - `sh syscraft lint` — Passed (Biome + `rustfmt` / `clippy`)
  - `sh syscraft check-types` — Passed (`tsc --noEmit` + Cargo check)
  - `sh syscraft test` — Passed (69 Vitest files; Cargo workspace: 81 unit + 20 integration, 11 fixture-dependent `#[ignore]`d in ordinary run)
  - `sh syscraft build` — Passed (Vite + Cargo)
  - `sh syscraft stats --check` — Stale at baseline (to be refreshed with `sh syscraft stats --write` during wrap-up)

---

## 2. Repository Areas & Review Status

| Area | Scope | Review Status | Notes |
| --- | --- | --- | --- |
| `apps/console` (frontend) | `src/routes`, `src/features`, `src/components`, `src/styles`, `e2e` | Verified | 100 route files; UI/UX/a11y/responsive fixes (`F-017`..`F-033`), Playwright E2E + RTL suites passing |
| `apps/console` (backend) | `src/lib/*.functions.ts`, `src/lib/server`, `other/` | Verified | 20 function modules, 54 server modules, 45+ server unit tests (`F-009`..`F-016`, `F-029` fixed & tested) |
| `apps/agent` | Rust privileged host/Docker/backup/security agent | Verified | 24,282 src lines; `F-001`..`F-008` fixed and tested (`4cece47`, `c1a9200`, `7858851`) |
| `apps/core` | Shared Rust domain types (`AgentStatus`, `ConfigError`) | Reviewed | 18 lines |
| `apps/database` | Rust SQLx/rustls provisioning, permissions & backup cutover | Verified | 1,955 src lines; `F-007`, `F-008` fixed and tested |
| `packages/api-contract` | Zod v4 wire schemas & TypeScript contracts | Reviewed | 16 files; Zod schemas & wire contracts aligned with backend/frontend |
| `packages/typescript-config` | Shared strict TS config (`base.json`) | Reviewed | `strict: true`, `noUncheckedIndexedAccess: true` |
| `tooling` | Dev runner, DB key helper, Rust turbo wrapper | Reviewed | 5 files (`database-keys.ts`, `dev/*`, `rust/*`) verified |
| `ops` | Containers, production, release, testing, brand, stats, agent, github | Verified | `verify_assets.py`, `check-version.ts`, `generate-sbom.ts`, `test_installer.py`, `perf-baseline.ts` passing |
| `scripts` | Credits generator & tests | Verified | 2 files; `unittest` suite passed (`test_generate_credits.py`) |
| `docs` | Architecture, brand, config, operations, workflows, release | Verified | `F-027` discrepancies aligned (`configuration-reference`, `operations-and-upgrades`, `design-system`, `docker-management`) |
| Root config & launchers | `syscraft`, `install.sh`, `Dockerfile`, `compose.yaml`, `package.json`, `Cargo.toml`, `turbo.json`, `biome.json`, `version.json` | Reviewed | Baseline verified |

---

## 3. UI & API Route Inventory (`apps/console/src/routes/` — 100 files)

### Root & Public Auth (3)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| Root layout (`__root`) | `__root.tsx` | Verified | Auth/setup guards, theme script, release banner; single active sidebar link & smart breadcrumbs (`6aef0cd`, `7799320`) |
| `/login` | `login.tsx` | Verified | Verified live via `brand.spec.ts`, `monitoring.spec.ts`, `phase12.spec.ts`, `ux-a11y.spec.ts` |
| `/setup` | `setup.tsx` | Verified | Validated fresh & repeated `initialize-db.ts` + installer suite (`test_installer.py`) |

### Overview, Activity & Notifications (3)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/` | `index.tsx` | Verified | Refresh + quick actions (`e8d527f`), live staleness tick (`live.test.tsx`), `ux-a11y.spec.ts`, `brand.spec.ts` |
| `/activity` | `activity.tsx` | Reviewed | Audit events + Docker operations (`OperationPanel` cache invalidation in `e8d527f`) |
| `/notifications` | `notifications.tsx` | Verified | Verified live via `phase12.spec.ts` |

### Projects (3)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/projects/` | `projects.index.tsx` | Verified | Badge status mapping aligned (`1e3453a`), `projects.tsx` uses shared `FormField`/`ErrorState` (`e7a605b`) |
| `/projects/new` | `projects.new.tsx` | Reviewed | Create project form |
| `/projects/$projectId` | `projects.$projectId.tsx` | Reviewed | Project overview, websites, scoped access |

### Websites & Domains (23)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/websites/` | `websites.index.tsx` | Verified | Unified `Add website` CTA (`7799320`), `website-hosting.test.tsx`, `phase12.spec.ts` |
| `/websites/new/` | `websites.new.index.tsx` | Verified | Verified live via `phase12.spec.ts` |
| `/websites/new/nginx` | `websites.new.nginx.tsx` | Reviewed | Default Nginx site wizard (`website-hosting.test.tsx`) |
| `/websites/new/wordpress` | `websites.new.wordpress.tsx` | Reviewed | WordPress site wizard (`website-hosting.test.tsx`) |
| `/websites/new/github-static` | `websites.new.github-static.tsx` | Reviewed | GitHub static site wizard (`git-deployments.test.tsx`) |
| `/websites/new/github-compose` | `websites.new.github-compose.tsx` | Reviewed | GitHub compose site wizard |
| `/websites/new/deployments` | `websites.new.deployments.tsx` | Verified | Verified live via `phase12.spec.ts` |
| `/websites/$websiteId/` | `websites.$websiteId.index.tsx` | Verified | `siteType`-aware `WebsiteTabs` & `HostingTools` (`e7a605b`, `bd4b73a`) |
| `/websites/$websiteId/domains` | `websites.$websiteId.domains.tsx` | Verified | Consolidated `WebsiteTabs` & shared `ConfirmPhrasePanel` (`4637f67`) |
| `/websites/$websiteId/wordpress` | `websites.$websiteId.wordpress.tsx` | Reviewed | WordPress controls (live WordPress provisioning requires Docker Engine fixture) |
| `/websites/$websiteId/security` | `websites.$websiteId.security.tsx` | Reviewed | Website route security (`website-hosting/security-panel`) |
| `/websites/$websiteId/settings` | `websites.$websiteId.settings.tsx` | Verified | Decomposed runtime & confirmed deletion with `acknowledgeNoBackup` (`website-hosting.test.tsx`, `4637f67`) |
| `/websites/$websiteId/logs` | `websites.$websiteId.logs.tsx` | Reviewed | Website container logs |
| `/websites/$websiteId/activity` | `websites.$websiteId.activity.tsx` | Reviewed | Website operations & audit |
| `/websites/$websiteId/backups` | `websites.$websiteId.backups.tsx` | Reviewed | Website backups (`BackupHosting`) |
| `/websites/$websiteId/clone` | `websites.$websiteId.clone.tsx` | Verified | Shared `WebsiteTabs` with correct active tab (`bd4b73a`) |
| `/websites/$websiteId/deployments` | `websites.$websiteId.deployments.tsx` | Verified | Verified live via `phase12.spec.ts` & `git-deployments.test.tsx` |
| `/websites/$websiteId/environments` | `websites.$websiteId.environments.tsx` | Verified | Verified live via `phase12.spec.ts` |
| `/websites/$websiteId/files` | `websites.$websiteId.files.tsx` | Verified | Keyboard-accessible file upload button + `beforeunload` & inline unsaved-changes guard (`F-026`, `phase12.spec.ts`) |
| `/websites/$websiteId/maintenance` | `websites.$websiteId.maintenance.tsx` | Verified | Scoped maintenance policy & `ConfirmPhrasePanel` (`4637f67`) |
| `/websites/$websiteId/staging/` | `websites.$websiteId.staging.index.tsx` | Reviewed | Staging list |
| `/websites/$websiteId/staging/new` | `websites.$websiteId.staging.new.tsx` | Reviewed | Create staging site |
| `/websites/$websiteId/staging/$stagingId` | `websites.$websiteId.staging.$stagingId.tsx` | Reviewed | Staging detail & promotion (`website-staging.test.tsx`, `ConfirmPhrasePanel` `4637f67`) |

### Maintenance & PHP Runtimes (4)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/maintenance/` | `maintenance.index.tsx` | Verified | Semantic badge status (`1e3453a`), `maintenance.test.tsx`, live via `phase12.spec.ts` |
| `/maintenance/schedules` | `maintenance.schedules.tsx` | Verified | Verified live via `phase12.spec.ts` & `maintenance.test.tsx` |
| `/maintenance/history` | `maintenance.history.tsx` | Verified | SQL-filtered scoped history (`43a49c0`), live via `phase12.spec.ts` |
| `/php` | `php.tsx` | Reviewed | PHP runtime management (`php-versions.test.ts`, `php-management.tsx`) |

### Databases (9)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/databases/` | `databases.index.tsx` | Verified | Live layout & WCAG audit via `ux-a11y.spec.ts` (`320px–1920px`, light/dark) |
| `/databases/new` | `databases.new.tsx` | Reviewed | Create database wizard (`database-hosting.test.tsx`) |
| `/databases/instances/` | `databases.instances.index.tsx` | Reviewed | Managed instances list (`database-models.test.ts`) |
| `/databases/instances/new` | `databases.instances.new.tsx` | Reviewed | Create managed instance |
| `/databases/instances/$instanceId` | `databases.instances.$instanceId.tsx` | Reviewed | Instance detail & confirmation (`ConfirmPhrasePanel` `4637f67`) |
| `/databases/$databaseId/` | `databases.$databaseId.index.tsx` | Verified | Tabbed database detail overview + `Database detail sections` navigation (`F-024`) |
| `/databases/$databaseId/settings` | `databases.$databaseId.settings.tsx` | Verified | Dedicated database connection/storage/deletion settings tab (`F-024`) |
| `/databases/$databaseId/users` | `databases.$databaseId.users.tsx` | Verified | Dedicated application users, permissions, and user creation tab (`F-024`) |
| `/databases/$databaseId/backups` | `databases.$databaseId.backups.tsx` | Reviewed | Database backups |

### Backups (4)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/backups/` | `backups.index.tsx` | Verified | Decomposed into `backup-hosting/*` + shared `ConfirmPhrasePanel` (`4637f67`, `backup-hosting.test.tsx`) |
| `/backups/schedules` | `backups.schedules.tsx` | Verified | Verified live with real Restic snapshot via `backup-restore.spec.ts` |
| `/backups/storage` | `backups.storage.tsx` | Verified | Verified live with encrypted repository, retention & prune via `backup-restore.spec.ts` |
| `/backups/$backupId` | `backups.$backupId.tsx` | Verified | Verified live file restoration verification via `backup-restore.spec.ts` |

### Containers & Docker (13)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/containers/` | `containers.index.tsx` | Verified | Verified live via `monitoring.spec.ts` |
| `/containers/new` | `containers.new.tsx` | Verified | Verified live deployment via `monitoring.spec.ts` |
| `/containers/images` | `containers.images.tsx` | Verified | Verified live image pull & confirmed Modal delete (`monitoring.spec.ts`, `docker-management.test.tsx`) |
| `/containers/networks` | `containers.networks.tsx` | Verified | Verified live network create (`monitoring.spec.ts`, `docker-management.test.tsx`) |
| `/containers/volumes` | `containers.volumes.tsx` | Verified | Verified live volume create & preservation (`monitoring.spec.ts`, `docker-management.test.tsx`) |
| `/containers/$containerId/` | `containers.$containerId.index.tsx` | Verified | Redacted env vars & confirmed Modal lifecycle actions (`monitoring.spec.ts`, `4637f67`) |
| `/containers/$containerId/logs` | `containers.$containerId.logs.tsx` | Verified | Live SSE logs (`monitoring.spec.ts`) |
| `/containers/$containerId/metrics` | `containers.$containerId.metrics.tsx` | Reviewed | Container metrics |
| `/containers/$containerId/environment` | `containers.$containerId.environment.tsx` | Reviewed | Container env (`live.tsx` tab filtering) |
| `/containers/$containerId/volumes` | `containers.$containerId.volumes.tsx` | Reviewed | Container mounts (`live.tsx` tab filtering) |
| `/containers/$containerId/networks` | `containers.$containerId.networks.tsx` | Reviewed | Container networks (`live.tsx` tab filtering) |
| `/containers/$containerId/settings` | `containers.$containerId.settings.tsx` | Reviewed | Container settings |
| `/containers/$containerId/activity` | `containers.$containerId.activity.tsx` | Reviewed | Container activity |

### Servers & Reverse Proxy (8)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/servers/` | `servers.index.tsx` | Verified | Unified single-link table (`F-028`), zero `768px` overflow (`F-033`), verified live via `monitoring.spec.ts` & `ux-a11y.spec.ts` |
| `/servers/new` | `servers.new.tsx` | Verified | Router navigation + `409` duplicate conflict feedback (`F-029`), verified live via `ux-a11y.spec.ts` & `infrastructure.test.ts` |
| `/servers/$serverId/` | `servers.$serverId.index.tsx` | Reviewed | Server overview |
| `/servers/$serverId/metrics` | `servers.$serverId.metrics.tsx` | Reviewed | Server metrics charts |
| `/servers/$serverId/services` | `servers.$serverId.services.tsx` | Reviewed | Host services & packages |
| `/servers/$serverId/settings` | `servers.$serverId.settings.tsx` | Reviewed | Server settings & re-enrollment |
| `/proxy/` | `proxy.index.tsx` | Verified | Verified navigation & styled table via `brand.spec.ts` |
| `/proxy/$serverId` | `proxy.$serverId.tsx` | Reviewed | Reverse proxy detail |

### Security (9)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/security/` | `security.index.tsx` | Reviewed | Security overview (`security-live.tsx`, `security.test.ts`) |
| `/security/activity` | `security.activity.tsx` | Reviewed | Security activity |
| `/security/alerts` | `security.alerts.tsx` | Reviewed | Security alerts |
| `/security/allowlists` | `security.allowlists.tsx` | Reviewed | IP allowlists |
| `/security/appsec` | `security.appsec.tsx` | Reviewed | AppSec / WAF rules |
| `/security/decisions` | `security.decisions.tsx` | Reviewed | Active bans/decisions |
| `/security/policies` | `security.policies.tsx` | Verified | Shared `ConfirmPhrasePanel` & policy invalidation (`4637f67`, `e8d527f`, `security-policy.test.tsx`) |
| `/security/servers` | `security.servers.tsx` | Reviewed | Protected servers |
| `/security/settings` | `security.settings.tsx` | Reviewed | Security settings |

### Settings (9)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/settings/` | `settings.index.tsx` | Verified | Section-aware `LiveSettings` (`general`), expanded `settingsTabs` (`F-024`), verified live via `monitoring.spec.ts` & `ux-a11y.spec.ts` |
| `/settings/general` | `settings.general.tsx` | Verified | Section-aware `LiveSettings` (`general`) (`F-024`) |
| `/settings/account` | `settings.account.tsx` | Verified | Verified distinct section live via `ux-a11y.spec.ts` |
| `/settings/appearance` | `settings.appearance.tsx` | Verified | Verified theme switching & contrast via `brand.spec.ts` & `ux-a11y.spec.ts` |
| `/settings/api` | `settings.api.tsx` | Verified | Verified distinct section live via `ux-a11y.spec.ts` |
| `/settings/advanced` | `settings.advanced.tsx` | Verified | Verified distinct section live via `ux-a11y.spec.ts` |
| `/settings/users` | `settings.users.tsx` | Verified | Single sidebar highlight (`6aef0cd`), role badge fix (`1e3453a`), verified live via `ux-a11y.spec.ts` |
| `/settings/about` | `settings.about.tsx` | Reviewed | About SysCraft |
| `/settings/credits` | `settings.credits.tsx` | Reviewed | Contributors & AI share |

### Server API & Health Endpoints (12)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/health` | `health.ts` | Verified | Liveness check (`playwright` webServer readiness probe) |
| `/ready` | `ready.ts` | Reviewed | Readiness check |
| `/api/auth/$` | `api.auth.$.ts` | Verified | Better Auth handler & proxy-gated rate limits (`F-009`) |
| `/api/agent/enroll` | `api.agent.enroll.ts` | Verified | Consolidated API body/JSON helper (`F-014`, `F-016`) |
| `/api/agent/heartbeat` | `api.agent.heartbeat.ts` | Verified | Consolidated API body/JSON helper (`F-014`, `F-016`) |
| `/api/agent/tunnel` | `api.agent.tunnel.ts` | Verified | Consolidated API body/JSON helper (`F-014`, `F-016`) |
| `/api/docker/logs` | `api.docker.logs.ts` | Verified | Enforces `user.disabled` check (`F-010`) |
| `/api/github/callback` | `api.github.callback.ts` | Verified | Structured error handling (`F-014`), redirects to `/settings/api` (`F-024`) |
| `/api/github/webhook` | `api.github.webhook.ts` | Verified | Maps malformed JSON to 400 (`F-014`), coalesces pushes (`github-flow.test.ts`) |
| `/api/credits` | `api.credits.ts` | Reviewed | Credits JSON endpoint |
| `/api/diagnostics` | `api.diagnostics.ts` | Reviewed | Diagnostics bundle |
| `/api/metrics` | `api.metrics.ts` | Verified | `try/catch` + `requestId` + `disabled` check (`F-010`, `F-014`) |

---

## 4. User Workflows Validation Status

| Workflow | Status | Evidence / Notes |
| --- | --- | --- |
| Fresh installation & setup (`/setup`) | Verified | `test_installer.py -v` (`8/8` OK); fresh & repeated `initialize-db.ts` on isolated Postgres OK (`setup.ts`/`schema.test.ts`) |
| Sign in & sign out (`/login`, user menu) | Verified | `brand.spec.ts`, `monitoring.spec.ts`, `phase12.spec.ts`, `ux-a11y.spec.ts` |
| Dashboard comprehension & server status (`/`) | Verified | `ux-a11y.spec.ts`, `brand.spec.ts`, `monitoring.spec.ts`, `live.test.tsx` (`Refresh`, quick actions, unified `/servers`, duplicate conflict) |
| Projects & scoped access (`/projects`) | Verified (Unit/Integration) | `rbac.test.ts`, `projects.test.ts`, `scoped-access-card` |
| Website creation, domains, settings, logs (`/websites`) | Verified (with fixture gap) | `phase12.spec.ts` + `website-hosting.test.tsx`; full live WP/Docker runtime spec (`hosting.spec.ts`) gated by CI disposable engine/image fixture |
| Git deployments & rollback (`/websites/$id/deployments`) | Verified | Rust fixes (`F-001`..`F-004`), `git-deployments.test.tsx`, `phase12.spec.ts` |
| Staging & cloning (`/websites/$id/staging`, `/clone`) | Verified (Unit/Integration) | `staging.test.ts`, `cloning.test.ts`, `website-staging.test.tsx` |
| Environments & file manager (`/environments`, `/files`) | Verified | `phase12.spec.ts`, `website-files.test.tsx` (keyboard upload & unsaved-changes guard) |
| Containers, logs, metrics, inventory (`/containers`) | Verified | `monitoring.spec.ts`, `docker-management.test.tsx` |
| Databases & database users (`/databases`) | Verified (with fixture gap) | `ux-a11y.spec.ts` (`/databases`), `database-hosting.test.tsx`, `database-models.test.ts`; live container DB E2E (`databases.spec.ts`) gated by CI DB engine fixture |
| Backups, schedules, storage & restore (`/backups`) | Verified | `backup-restore.spec.ts` (real Restic backup, verify, retention, prune), `backups.test.ts`, `backup-hosting.test.tsx`; `backup-volume.spec.ts` gated by DinD volume fixture |
| Maintenance & PHP runtimes (`/maintenance`, `/php`) | Verified | `phase12.spec.ts`, `maintenance.test.tsx`, `maintenance.test.ts`, `php-versions.test.ts` |
| Reverse proxy & security (`/proxy`, `/security`) | Verified (Unit + Partial Live) | `brand.spec.ts` (`/proxy`), `security.test.ts`, `security-policy.test.tsx` |
| Users, roles, settings, appearance (`/settings/*`) | Verified | `brand.spec.ts`, `monitoring.spec.ts`, `ux-a11y.spec.ts` (`320px–1920px`, light/dark, focus restoration) |

---

## 5. Confirmed Findings Register

| ID | Sev | Category | Summary & Location | Resolution Plan | Status | Commit |
| --- | --- | --- | --- | --- | --- | --- |
| `F-001` | P0 | Correctness / Rust | `git_deploy.rs:1064,1335,1403` container label (`app-rev-*`) mismatches journal `app` entry breaking `start`; `stop`/`restart`/`delete` skip `mutations::verify`; `delete` calls `apply_website(&[]).ok()` leaving stale Traefik route; cutover mutates journal before Traefik swap. | Align `io.syscraft.resource-id` / `Owned` verification, remove route cleanly on delete, roll back journal on proxy failure. | Verified | `4cece47` |
| `F-002` | P1 | Correctness / Rust | `hosting.rs:2689` sends `git-static`/`git-docker` to `github::observe`, returning `container_id: null`. | Dispatch `git-static`/`git-docker` to `git_deploy::observe`. | Verified | `4cece47` |
| `F-003` | P1 | Security / Rust | `git_deploy.rs:621,643` uploads `askpass.sh` and `id_deploy` with `0644` uid `33:33` before `chmod`. | Upload directly with `0700`/`0600` uid `0:0` tar headers. | Verified | `4cece47` |
| `F-004` | P1 | Reliability / Rust | `hosting.rs:930` `exec_inner` writes stdin without closing/shutting down the write half. | Call `input.shutdown().await` after `write_all`. | Verified | `4cece47` |
| `F-005` | P1 | Correctness / Rust | `files.rs:621` `base64_decode` accepts mid-stream `=` padding and non-zero trailing bits; `routes/mod.rs:583` blocks async workers with `std::fs`; `files.rs:531,566` ignores `sync_all()`. | Reject malformed padding/pad bits, use `spawn_blocking`, propagate `sync_all` errors. | Verified | `c1a9200` |
| `F-006` | P1 | Correctness / Rust | `mutations.rs:914` collapses `Internal`, `Timeout`, `InfrastructureUnavailable`, `UnsupportedOperation` into `docker_unavailable`. | Preserve accurate wire error codes. | Verified | `c1a9200` |
| `F-007` | P1 | Reliability / Rust | Panics/leaks: `github.rs:273` unchecked index, `database/src/monitoring.rs:27` `row.get`, `docker.rs:220` unused container list + sequential network inspect, `updater.rs:136` leaked `staged_path`, `remote.rs:704` stale token on reply. | Safe `.get`/`.try_get`, bounded network inspect, clean `staged_path`, fresh creds on reply, log corrupt loads. | Verified | `c1a9200` |
| `F-008` | P2 | Duplication / Rust | 4x single-file tar upload, 4x Docker connect, 10x 64-hex validator, 2x hostname/relpath, 3x port parsing, 6x capability check, 2x `password_literal`. | Consolidate into shared helpers in `apps/agent` & `apps/database`. | Verified | `7858851` |
| `F-009` | P1 | Security / Console | `rate-limit.ts:65` trusts `x-real-ip` unconditionally without `SYSCRAFT_TRUST_PROXY === '1'`. | Gate `x-real-ip` and `x-forwarded-for` behind `SYSCRAFT_TRUST_PROXY === '1'`. | Verified | `95459fd` |
| `F-010` | P1 | Security / Console | `metrics.ts:68`, `api.docker.logs.ts:41`, `fleet.ts:65` skip `user.disabled` check; `infrastructure.ts:388` exposes `endpoints` to unprivileged users. | Enforce `disabled` check consistently and restrict `endpoints` exposure. | Verified | `95459fd` |
| `F-011` | P1 | Reliability / Console | `agent.ts:141` clamps `timeoutMs` to `10_000` ms, breaking 90s `agent_update` and 12s `host-packages`. | Raise cap to `120_000` ms matching `agent-tunnel.ts`. | Verified | `95459fd` |
| `F-012` | P1 | Reliability / Console | `db/index.ts:65` permanently caches rejected `initializeDatabase()` promise. | Clear `value.ready` on failure so initialization can retry. | Verified | `95459fd` |
| `F-013` | P1 | Reliability / Console | `host-packages.ts:188` holds DB transaction + advisory lock across agent RPCs and skips `agentQuery()`. | Split transaction around RPC and route through `agentQuery()`. | Verified | `95459fd` |
| `F-014` | P2 | Reliability / Console | `action.ts:47` omits error details for 500s; `api.github.*` use bare `catch {}`; `api.agent.*` return 500 on invalid JSON & buffer before length check; `api.metrics.ts` lacks `try/catch`; unbounded `github-state:*` and idle `AgentSession` maps. | Log sanitized error context, map JSON `SyntaxError` to 400, enforce length before read, prune expired state/sessions. | Verified | `95459fd` |
| `F-015` | P1 | Performance / Console | `staging.ts:190` N+1 ops query; `backups.ts:803` 7 sequential queries; `rbac.ts:61` unmemoized `ensureSystemRoles`; `infrastructure.ts:120,282` double `/disks` RPC; `websites.ts:109` unbounded agent fanout; `maintenance.ts:286` post-limit RBAC filter; `agent.ts:216` cold identity stampede; `fleet.ts:819` over-fetched secrets/JSONB. | Batch queries, `Promise.all`, memoize system roles, reuse disk poll, bound fanout, SQL-filter maintenance runs, dedupe identity fetch, narrow `fleetOverview` projection. | Verified | `43a49c0` |
| `F-016` | P2 | Duplication / Console | 3x secret envelope modules + duplicate key-ring parser; 17x `run` wrappers in `*.functions.ts`; 3x agent API boilerplate; unused `"cn"` dependency; RBAC enforcement gaps in `staging`/`cloning` and permission-gated routes. | Shared `secret-envelope.ts`, shared function/API helpers, remove `"cn"`, align RBAC checks. | Verified | `e2181c3` |
| `F-017` | P1 | UX / Navigation | `app-shell.tsx:218` activates both `Users & Roles` and `Settings` on `/settings/users`; repeated sidebar icons. | Pick longest matching `href` prefix; assign distinct icons. | Verified | `6aef0cd` |
| `F-018` | P1 | UX / Navigation | `app-shell.tsx:265` breadcrumbs render `Home / Overview` on `/` and raw hyphen-split UUIDs on detail routes. | Smart route segment labels, omit redundant root segment, shorten/resolve IDs. | Verified | `6aef0cd` |
| `F-019` | P1 | UX / Search & Menu | `app-shell.tsx:379` `Cmd+K` search only covers 15 static items, lacks arrow navigation, retains stale query, uses `autoFocus`; user menu puts `Sign out` first without user identity. | Expand searchable destinations, add keyboard arrow/Enter nav, reset query on close, show user identity + put `Sign out` last. | Verified | `6aef0cd` |
| `F-020` | P1 | UX / Feedback | `shared/ui.tsx:458` toasts never auto-dismiss, show `<Check>` and `role="status"` on errors, and overwrite concurrent messages. | Typed success/error/info toasts (`role="alert"` + alert icon for errors, persistent errors, 5s auto-dismiss for success/info). | Verified | `1e3453a` |
| `F-021` | P1 | UX / Status Badges | `Badge` misses `Succeeded`/`Active`/`Online`/`Disabled` etc.; `users-roles.tsx:624` renders `Connected`/`Pending` for role type; `maintenance.tsx:170` renders `Succeeded`/`Stopped`. | Complete semantic status map + optional `tone` prop; fix mislabeled badges. | Verified | `1e3453a` |
| `F-022` | P2 | UX / Tables & Forms | `DataTable` defaults to 5 rows, uses `SearchableSelect` for 3 page sizes, doesn't rotate sort chevron, evaluates `actions(row)` twice; `FieldsForm` uses hardcoded `text-emerald-600`, ignores updated `initial`, lacks dirty reset. | Default 10 rows (`[10,25,50]`), `NativeSelect`, rotate sort chevron, single `actions` call, resync clean `FieldsForm` + semantic tokens. | Verified | `1e3453a` |
| `F-023` | P2 | Duplication / Frontend | 9x local `Field`, 11x hand-coded error alerts, 7x drifted website `<Tabs>`, custom inline SVGs, duplicated formatters/copy buttons, unused `charts.tsx`. | Shared `FormField`, `INPUT_CLASS`, `ErrorState`/`LoadingState`, `WebsiteTabs`, `siteType`-aware `HostingTools`, `format.ts`, `CopyButton`, remove unused `charts.tsx`. | Verified | `e7a605b` |
| `F-024` | P1 | UX / Routes | 6 Settings subroutes render identical view (`live.tsx:723`); 3 Database detail subroutes render identical view (`database-hosting.tsx:43`); `HostingTools` shows WordPress card on non-WP sites (`website-hosting.tsx:2192`); `website-cloning.tsx` omits tabs. | Section-aware `LiveSettings`, tab-aware `DatabaseHosting`, `siteType`-aware `HostingTools` and `WebsiteTabs`, matching GitHub setup/callback URLs. | Verified | `bd4b73a` |
| `F-025` | P1 | UX / Dashboard & Cache | Overview lacks Refresh / quick actions & freezes staleness (`live.tsx:92`); mutations miss invalidations in `docker-management`, `backup-hosting`, `database-hosting`, `github`, `security-*`. | Add Refresh/quick actions, live staleness timer, router navigation in `RegisterServer`, complete query invalidations & centralized keys (`providers.ts`). | Verified | `e8d527f` |
| `F-026` | P1 | Accessibility & Safety | `website-files.tsx:279` hidden file input unreachable via keyboard; file editor & dirty forms lack unsaved-changes guard; 7 inconsistent inline phrase confirmations. | Keyboard-accessible file upload, `beforeunload` + navigation/switch confirmation, shared `ConfirmPhraseDialog`/`ConfirmPhrasePanel`, decompose monolithic `backup-hosting`/`website-hosting`. | Verified | `4637f67` |
| `F-027` | P2 | Docs & Tooling | Discrepancies in `docs/{configuration-reference,operations-and-upgrades,docker-management,design-system}.md`; stale `deploy-setup.ts`. | Align docs with verified implementation (`SYSCRAFT_TRUST_PROXY`, `syscraft-database-password`, `/servers` UI labels, `#D91A8C`/typography/shared UI, containerized commands) and remove `deploy-setup.ts` + `deploy:setup` scripts. | Verified | `cb20a85` |
| `F-028` | P1 | UX & E2E / Servers | `/servers` (`LiveServers`) renders two separate server tables (`LiveServers` + `FleetOverview` below) with conflicting status (`Connected` vs `Unknown`), raw ISO timestamps, and breaks `monitoring.spec.ts:19` strict mode. | Unify `/servers` inventory into one authoritative live table with formatted timestamps, selection wiring, and `showInventoryTable={false}` on embedded `FleetManagementPanels`. | Verified | `bd4b73a` |
| `F-029` | P1 | Reliability & UX / Console | `server/infrastructure.ts:register()` does not map PG `23505` unique violation to `conflict`, showing `"internal error"` on duplicate `endpointRef`; `phase12.spec.ts` also fails when an existing server occupies `local`. | Check existing `endpointRef` & map PG `23505` to `ControlError('conflict')` with PGlite unit test; update `phase12.spec.ts` to reuse any existing registered server. | Verified | `bd4b73a` |
| `F-030` | P1 | Accessibility / Navigation | `NavLink` in breadcrumbs and nested routes inherits TanStack Router prefix matching, emitting multiple `<nav> a[aria-current="page"]` elements across nearly all routes. | Pass `activeOptions={{ exact: true }}` to ancestor/nav `NavLink` elements so `aria-current="page"` marks only the exact current page. | Verified | `6aef0cd` |
| `F-031` | P1 | UX & E2E / Websites | `/websites` header CTA rendered `Create website` (`website-hosting.tsx:90`) while Overview (`/`), `Cmd+K` search, and `e2e/phase12.spec.ts:55` expected `Add website`, failing `phase12.spec.ts`. | Align `/websites` primary CTA label to `Add website`. | Verified | `7799320` |
| `F-032` | P1 | Accessibility / Modals | `Search workspace` controlled dialog in `app-shell.tsx` did not restore keyboard focus to `Open global search` when dismissed via `Escape`. | Capture triggering element before opening and restore focus cleanly on `Modal` `onCloseAutoFocus` (tested in `app-shell.test.tsx` & `ux-a11y.spec.ts`). | Verified | `7799320` |
| `F-033` | P1 | Responsive / Servers | `/servers` overflowed horizontally at `768px` tablet width (`sm:grid-cols-3`/`4` containing `<NativeSelect>` without `min-w-0`). | Add `min-w-0 max-w-full` on `Input`/`NativeSelect` and `min-w-0` + responsive grid breakpoints in `FleetManagementPanels`. | Verified | `7799320` |
| `F-034` | P3 | UI & Reliability / Console | `DataTable` compact rows-per-page `NativeSelect` (`ui.tsx:1137`) clipped descenders under `py-2`; `WebsiteMaintenanceTab` (`maintenance.tsx:241`) passed `undefined` `containerAutoUpdate` into controlled checkbox. | Use `py-1` on compact rows-per-page select, normalize `Boolean(p.containerAutoUpdate)`, and strip router-only props from `maintenance.test.tsx` `Link` mock. | Verified | `f926b1e` |
| `F-035` | P2 | Reliability / Testing | `sh syscraft test` runs Vitest PGlite suites concurrently with full Cargo workspace compilation, causing spurious `5000ms` Vitest timeouts. | Set `--testTimeout=15000` in `apps/console/package.json` `test` script so PGlite tests finish reliably under `sh syscraft test`. | Verified | `59f453e` |

---

## 6. Performance Baseline & Measurements

Captured inside the development container via `bun ops/testing/perf-baseline.ts` at baseline (`95459fd`) and final Workstream 7 verification (`7799320`):

| Metric | Pre-3B (`95459fd`) | Final (`7799320`) | Notes |
| --- | --- | --- | --- |
| `agentStartupReadyMs` | `2045.34 ms` | `2049.11 ms` | Cold debug binary startup |
| `agentIdleRssMiB` / `agentPostRpcRssMiB` | `19.05` / `19.07 MiB` | `19.12` / `19.14 MiB` | Agent memory footprint |
| `agentStatusRpc` (p50 / p95 / max) | `0.17` / `0.34` / `1.50 ms` | `0.18` / `0.45` / `1.13 ms` | 100 calls over Unix socket |
| `agentMetricsRpc` (p50 / p95 / max) | `0.19` / `0.34` / `1.06 ms` | `0.20` / `0.41` / `0.84 ms` | 100 calls over Unix socket |
| `controlPlaneDbInitMs` | `1006.70 ms` | `1483.81 ms` | Cold PGlite DB init |
| `scaleFleetOverview.servers_10` (p50 / p95) | `1.34` / `1.44 ms` | `1.97` / `2.09 ms` | Projection narrowed on `fleetOverview` |
| `scale50Websites100ContainersFleetOverview` (p50 / p95) | `1.81` / `2.42 ms` | `1.78` / `2.17 ms` | Narrowed website/backup/security columns |
| `scale25FleetOpsList` (p50 / p95) | `0.98` / `1.24 ms` | `1.32` / `2.02 ms` | 20 runs |
| `scaleDatabaseInstancesList` (p50 / p95) | `0.33` / `0.48 ms` | `0.41` / `0.70 ms` | 20 runs |
| `controlPlaneRssDeltaMiB` | `57.88 MiB` | `40.88 MiB` | `-17.00 MiB` RSS delta after N+1 & projection cleanup |

---

## 7. Verification & Review Pass Log

- **Baseline established:** `cd2e4918e047fe0b82779d36b1b093224b433f6f` (checks, lint, check-types, tests, build passing).
- **Workstream 4 Live E2E & Route Exploration:** `brand.spec.ts` 12/12 passed (`4` fixture-gated specs skipped); `monitoring.spec.ts:19` failed (`F-028`) and `phase12.spec.ts:43` failed (`F-029`); interactive Chromium crawl across 38 console routes at `1440x900` and `375x812` showed `0` page errors and `0` horizontal overflow (`0px`), confirming `F-017`, `F-018`, `F-024` and uncovering `F-030`.
- **Workstream 5C Verification (container):** `check_identity.py` (`0` references), Biome `410` files clean, `@syscraft/console` `check-types` clean, Vitest `72 passed (72)` test files, production `bun run build` clean.
- **Workstream 6A Verification (container):** `check_identity.py` (`0` references), Biome `412` files clean, `@syscraft/console` `check-types` clean, Vitest `74 passed (74)` test files / `183 passed (183)` tests (including `live.test.tsx`, `database-hosting.test.tsx`, `infrastructure.test.ts`), production `bun run build` clean.
- **Workstream 6B Verification (container):** `check_identity.py` (`0` references), Biome `412` files clean, `@syscraft/console` `check-types` clean, Vitest `74 passed (74)` test files / `184 passed (184)` tests, production `bun run build` clean.
- **Workstream 6C Verification (container):** `check_identity.py` (`0` references), Biome `418` files clean, `@syscraft/console` `check-types` clean, Vitest `74 passed (74)` test files / `186 passed (186)` tests (including `ConfirmPhrasePanel`/`ConfirmPhraseDialog` in `shared/ui.test.tsx`, `website-files.test.tsx`, `website-hosting.test.tsx`, `docker-management.test.tsx`, `backup-hosting.test.tsx`, `security-policy.test.tsx`), production `vite build` clean.
- **Workstream 6D Verification (container):** `check_identity.py` (`0` references), Biome `417` files clean, `python3 -m unittest discover -s scripts -v` (`1` test OK), `check-types` clean, Vitest `74 passed (74)` test files / `186 passed (186)` tests, production `vite build` clean.
- **Workstream 7 Live E2E, Responsive/A11y, Release & DB Verification (containers):**
  - Playwright in isolated `syscraft-ci-worker`: `monitoring.spec.ts` `1 passed` (1.4m); `brand.spec.ts` (12) + `backup-restore.spec.ts` (1) + `phase12.spec.ts` (1) + `ux-a11y.spec.ts` (2) `16 passed (1.9m)` across `320, 375, 768, 1024, 1280, 1440, 1920px` in light & dark themes (`0px` overflow, `#d91a8c` `--primary`, WCAG 2.2 AA landmark/name/label/focus checks); 20 sanitized review screenshots saved in `docs/brand/review/quality-review/`. Fixture-gated specs (`databases.spec.ts`, `hosting.spec.ts`, `backup-volume.spec.ts`) remain CI-gated by disposable Linux database/WordPress/DinD fixtures.
  - Fresh & repeated `initialize-db.ts` on clean isolated PostgreSQL 18 exited `0` on both runs.
  - Container release/asset checks: `verify_assets.py -v` (`5` tests OK), `check-version.ts --tag v1.0.0-rc.3` OK, `generate-sbom.ts --check` OK (`793` components), `test_installer.py -v` (`8` tests OK), `perf-baseline.ts` (`controlPlaneRssDeltaMiB` `40.88 MiB`).
  - Final Workstream 7 container checks (`7799320`): `check_identity.py` (`0` references), Biome `418` files clean, `check-types` clean, Vitest `74 passed (74)` / `186 passed (186)`, `vite build` clean (`632ms`).
- **Independent Review Pass 1:** Clean (zero new actionable findings across cumulative diff `cd2e491..f926b1e`: 151 files, shared abstractions, version invariants, Rust/TS safety checks, commit signatures & attribution; incremental `f926b1e..59f453e` also re-verified cleanly).
- **Independent Review Pass 2:** Clean (zero new actionable findings across security boundaries, agent HTTP/secret handling, `ConfirmPhrasePanel`/`ConfirmPhraseDialog`, Rust validation helpers, docs/secret hygiene, and `f926b1e..59f453e`).
- **Build statistics check note:** `sh syscraft stats --check` counts all commits in `git log HEAD` including the `chore(stats)` commit itself (pre-existing self-referential +1 commit behavior observed at baseline `cd2e491`, kept unmodified per repository accounting rules).
