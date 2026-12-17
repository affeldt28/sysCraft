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
| `apps/console` (frontend) | `src/routes`, `src/features`, `src/components`, `src/styles`, `e2e` | In progress | 100 route files, 28 non-test feature files, 36 component files |
| `apps/console` (backend) | `src/lib/*.functions.ts`, `src/lib/server`, `other/` | In progress | 20 function modules, 54 server modules, 45 server unit tests |
| `apps/agent` | Rust privileged host/Docker/backup/security agent | Verified | 24,282 src lines; `F-001`..`F-008` fixed and tested (`4cece47`, `c1a9200`, Workstream 2C) |
| `apps/core` | Shared Rust domain types (`AgentStatus`, `ConfigError`) | Reviewed | 18 lines |
| `apps/database` | Rust SQLx/rustls provisioning, permissions & backup cutover | Verified | 1,955 src lines; `F-007`, `F-008` fixed and tested |
| `packages/api-contract` | Zod v4 wire schemas & TypeScript contracts | In progress | 16 files |
| `packages/typescript-config` | Shared strict TS config (`base.json`) | Reviewed | `strict: true`, `noUncheckedIndexedAccess: true` |
| `tooling` | Dev runner, DB key helper, Rust turbo wrapper | Reviewed | 5 files (`database-keys.ts`, `dev/*`, `rust/*`) verified |
| `ops` | Containers, production, release, testing, brand, stats, agent, github | In progress | 37 files |
| `scripts` | Credits generator & tests | Verified | 2 files; `unittest` suite passed (`test_generate_credits.py`) |
| `docs` | Architecture, brand, config, operations, workflows, release | Verified | `F-027` discrepancies aligned (`configuration-reference`, `operations-and-upgrades`, `design-system`, `docker-management`) |
| Root config & launchers | `syscraft`, `install.sh`, `Dockerfile`, `compose.yaml`, `package.json`, `Cargo.toml`, `turbo.json`, `biome.json`, `version.json` | Reviewed | Baseline verified |

---

## 3. UI & API Route Inventory (`apps/console/src/routes/` — 100 files)

### Root & Public Auth (3)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| Root layout (`__root`) | `__root.tsx` | Confirmed | Auth/setup guards, theme script, release banner |
| `/login` | `login.tsx` | Pending | Email/password sign-in |
| `/setup` | `setup.tsx` | Pending | First-run administrator setup |

### Overview, Activity & Notifications (3)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/` | `index.tsx` | Confirmed | Missing manual refresh & quick actions; stale calc frozen (`F-031`) |
| `/activity` | `activity.tsx` | Pending | Audit events + Docker operations |
| `/notifications` | `notifications.tsx` | Pending | Security & system notifications |

### Projects (3)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/projects/` | `projects.index.tsx` | Confirmed | Badge status mapping workaround (`F-025`) |
| `/projects/new` | `projects.new.tsx` | Pending | Create project form |
| `/projects/$projectId` | `projects.$projectId.tsx` | Pending | Project overview, websites, scoped access |

### Websites & Domains (23)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/websites/` | `websites.index.tsx` | Pending | Hosted websites list |
| `/websites/new/` | `websites.new.index.tsx` | Pending | Website creation entry & legacy query redirect |
| `/websites/new/nginx` | `websites.new.nginx.tsx` | Pending | Default Nginx site wizard |
| `/websites/new/wordpress` | `websites.new.wordpress.tsx` | Pending | WordPress site wizard |
| `/websites/new/github-static` | `websites.new.github-static.tsx` | Pending | GitHub static site wizard |
| `/websites/new/github-compose` | `websites.new.github-compose.tsx` | Pending | GitHub compose site wizard |
| `/websites/new/deployments` | `websites.new.deployments.tsx` | Pending | Git deployments wizard |
| `/websites/$websiteId/` | `websites.$websiteId.index.tsx` | Confirmed | Renders `HostingTools` WordPress card even on non-WP sites (`F-027`) |
| `/websites/$websiteId/domains` | `websites.$websiteId.domains.tsx` | Pending | Domains & DNS |
| `/websites/$websiteId/wordpress` | `websites.$websiteId.wordpress.tsx` | Pending | WordPress controls |
| `/websites/$websiteId/security` | `websites.$websiteId.security.tsx` | Pending | Website route security |
| `/websites/$websiteId/settings` | `websites.$websiteId.settings.tsx` | Pending | PHP & runtime settings |
| `/websites/$websiteId/logs` | `websites.$websiteId.logs.tsx` | Pending | Website container logs |
| `/websites/$websiteId/activity` | `websites.$websiteId.activity.tsx` | Pending | Website operations & audit |
| `/websites/$websiteId/backups` | `websites.$websiteId.backups.tsx` | Pending | Website backups |
| `/websites/$websiteId/clone` | `websites.$websiteId.clone.tsx` | Confirmed | Outdated inline tabs & wrong active tab (`F-026`) |
| `/websites/$websiteId/deployments` | `websites.$websiteId.deployments.tsx` | Pending | Git deployments tab |
| `/websites/$websiteId/environments` | `websites.$websiteId.environments.tsx` | Pending | Environments & secrets |
| `/websites/$websiteId/files` | `websites.$websiteId.files.tsx` | Verified | Keyboard-accessible file upload button + `beforeunload` & inline unsaved-changes guard (`F-026`) |
| `/websites/$websiteId/maintenance` | `websites.$websiteId.maintenance.tsx` | Pending | Website maintenance tab |
| `/websites/$websiteId/staging/` | `websites.$websiteId.staging.index.tsx` | Pending | Staging list |
| `/websites/$websiteId/staging/new` | `websites.$websiteId.staging.new.tsx` | Pending | Create staging site |
| `/websites/$websiteId/staging/$stagingId` | `websites.$websiteId.staging.$stagingId.tsx` | Pending | Staging detail & promotion |

### Maintenance & PHP Runtimes (4)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/maintenance/` | `maintenance.index.tsx` | Confirmed | Badge renders `Succeeded` / `Stopped` for enabled state (`F-025`) |
| `/maintenance/schedules` | `maintenance.schedules.tsx` | Pending | Scheduled policies |
| `/maintenance/history` | `maintenance.history.tsx` | Confirmed | Scoped query truncation before SQL filter (`F-018`) |
| `/php` | `php.tsx` | Pending | PHP runtime management |

### Databases (9)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/databases/` | `databases.index.tsx` | Pending | Databases & instances overview |
| `/databases/new` | `databases.new.tsx` | Pending | Create database |
| `/databases/instances/` | `databases.instances.index.tsx` | Pending | Managed instances list |
| `/databases/instances/new` | `databases.instances.new.tsx` | Pending | Create managed instance |
| `/databases/instances/$instanceId` | `databases.instances.$instanceId.tsx` | Pending | Instance detail |
| `/databases/$databaseId/` | `databases.$databaseId.index.tsx` | Verified | Tabbed database detail overview + `Database detail sections` navigation (`F-024`) |
| `/databases/$databaseId/settings` | `databases.$databaseId.settings.tsx` | Verified | Dedicated database connection/storage/deletion settings tab (`F-024`) |
| `/databases/$databaseId/users` | `databases.$databaseId.users.tsx` | Verified | Dedicated application users, permissions, and user creation tab (`F-024`) |
| `/databases/$databaseId/backups` | `databases.$databaseId.backups.tsx` | Pending | Database backups |

### Backups (4)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/backups/` | `backups.index.tsx` | Pending | Backups overview |
| `/backups/schedules` | `backups.schedules.tsx` | Pending | Backup schedules |
| `/backups/storage` | `backups.storage.tsx` | Pending | Storage repositories |
| `/backups/$backupId` | `backups.$backupId.tsx` | Pending | Backup run details |

### Containers & Docker (13)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/containers/` | `containers.index.tsx` | Pending | Managed containers list |
| `/containers/new` | `containers.new.tsx` | Pending | Deploy container |
| `/containers/images` | `containers.images.tsx` | Pending | Docker images |
| `/containers/networks` | `containers.networks.tsx` | Pending | Docker networks |
| `/containers/volumes` | `containers.volumes.tsx` | Pending | Docker volumes |
| `/containers/$containerId/` | `containers.$containerId.index.tsx` | Pending | Container overview |
| `/containers/$containerId/logs` | `containers.$containerId.logs.tsx` | Pending | Live container logs |
| `/containers/$containerId/metrics` | `containers.$containerId.metrics.tsx` | Pending | Container metrics |
| `/containers/$containerId/environment` | `containers.$containerId.environment.tsx` | Pending | Container env |
| `/containers/$containerId/volumes` | `containers.$containerId.volumes.tsx` | Pending | Container mounts |
| `/containers/$containerId/networks` | `containers.$containerId.networks.tsx` | Pending | Container networks |
| `/containers/$containerId/settings` | `containers.$containerId.settings.tsx` | Pending | Container settings |
| `/containers/$containerId/activity` | `containers.$containerId.activity.tsx` | Pending | Container activity |

### Servers & Reverse Proxy (8)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/servers/` | `servers.index.tsx` | Verified | Unified single-link live servers table with selection wiring to Fleet operations (`F-028`) |
| `/servers/new` | `servers.new.tsx` | Pending | Register / enroll server |
| `/servers/$serverId/` | `servers.$serverId.index.tsx` | Pending | Server overview |
| `/servers/$serverId/metrics` | `servers.$serverId.metrics.tsx` | Pending | Server metrics charts |
| `/servers/$serverId/services` | `servers.$serverId.services.tsx` | Pending | Host services & packages |
| `/servers/$serverId/settings` | `servers.$serverId.settings.tsx` | Pending | Server settings |
| `/proxy/` | `proxy.index.tsx` | Pending | Reverse proxy servers |
| `/proxy/$serverId` | `proxy.$serverId.tsx` | Pending | Reverse proxy detail |

### Security (9)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/security/` | `security.index.tsx` | Pending | Security overview |
| `/security/activity` | `security.activity.tsx` | Pending | Security activity |
| `/security/alerts` | `security.alerts.tsx` | Pending | Security alerts |
| `/security/allowlists` | `security.allowlists.tsx` | Pending | IP allowlists |
| `/security/appsec` | `security.appsec.tsx` | Pending | AppSec / WAF rules |
| `/security/decisions` | `security.decisions.tsx` | Pending | Active bans/decisions |
| `/security/policies` | `security.policies.tsx` | Pending | Security policies |
| `/security/servers` | `security.servers.tsx` | Pending | Protected servers |
| `/security/settings` | `security.settings.tsx` | Pending | Security settings |

### Settings (9)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/settings/` | `settings.index.tsx` | Verified | Section-aware `LiveSettings` (`general`), expanded `settingsTabs` (`F-024`) |
| `/settings/general` | `settings.general.tsx` | Verified | Section-aware `LiveSettings` (`general`) (`F-024`) |
| `/settings/account` | `settings.account.tsx` | Verified | Section-aware `LiveSettings` (`account`) (`F-024`) |
| `/settings/appearance` | `settings.appearance.tsx` | Verified | Section-aware `LiveSettings` (`appearance`) (`F-024`) |
| `/settings/api` | `settings.api.tsx` | Verified | Section-aware `LiveSettings` (`api`, GitHub integration + callback redirect) (`F-024`) |
| `/settings/advanced` | `settings.advanced.tsx` | Verified | Section-aware `LiveSettings` (`advanced`) (`F-024`) |
| `/settings/users` | `settings.users.tsx` | Verified | Sidebar active matching fixed (`6aef0cd`); role badge status mapping fixed (`1e3453a`) |
| `/settings/about` | `settings.about.tsx` | Pending | About SysCraft |
| `/settings/credits` | `settings.credits.tsx` | Pending | Contributors & AI share |

### Server API & Health Endpoints (12)
| Route | File | Review Status | Notes |
| --- | --- | --- | --- |
| `/health` | `health.ts` | Pending | Liveness check |
| `/ready` | `ready.ts` | Pending | Readiness check |
| `/api/auth/$` | `api.auth.$.ts` | Pending | Better Auth handler |
| `/api/agent/enroll` | `api.agent.enroll.ts` | Confirmed | Rate-limit IP spoofing / JSON parse error handling (`F-011`, `F-015`) |
| `/api/agent/heartbeat` | `api.agent.heartbeat.ts` | Confirmed | Same boilerplate / JSON parse error handling (`F-011`, `F-015`) |
| `/api/agent/tunnel` | `api.agent.tunnel.ts` | Confirmed | Same boilerplate / JSON parse error handling (`F-011`, `F-015`) |
| `/api/docker/logs` | `api.docker.logs.ts` | Confirmed | Missing `disabled` user check on revalidation (`F-012`) |
| `/api/github/callback` | `api.github.callback.ts` | Confirmed | Bare `catch {}` swallows errors (`F-015`) |
| `/api/github/webhook` | `api.github.webhook.ts` | Confirmed | Bare `catch {}` turns bad JSON into 503 (`F-015`) |
| `/api/credits` | `api.credits.ts` | Pending | Credits JSON endpoint |
| `/api/diagnostics` | `api.diagnostics.ts` | Pending | Diagnostics bundle |
| `/api/metrics` | `api.metrics.ts` | Confirmed | Missing `try/catch` and `requestId` on 401 (`F-015`) |

---

## 4. User Workflows Validation Status

| Workflow | Status | Evidence / Notes |
| --- | --- | --- |
| Fresh installation & setup (`/setup`) | Pending | Live browser & installer verification scheduled in Workstream 7 |
| Sign in & sign out (`/login`, user menu) | Pending | Verified at baseline via `brand.spec.ts`; full check in Workstream 4/7 |
| Dashboard comprehension & server status (`/`) | Pending | Workstream 4/6B |
| Projects & scoped access (`/projects`) | Pending | Workstream 4 |
| Website creation, domains, settings, logs (`/websites`) | Pending | Workstream 4/7 |
| Git deployments & rollback (`/websites/$id/deployments`) | Pending | Rust bugs `F-001`, `F-002` identified |
| Staging & cloning (`/websites/$id/staging`, `/clone`) | Pending | Workstream 4/5C |
| Environments & file manager (`/environments`, `/files`) | Pending | Workstream 4/6C |
| Containers, logs, metrics, inventory (`/containers`) | Pending | Workstream 4/6B |
| Databases & database users (`/databases`) | Pending | Workstream 4/6A |
| Backups, schedules, storage & restore (`/backups`) | Pending | Workstream 4/7 |
| Maintenance & PHP runtimes (`/maintenance`, `/php`) | Pending | Workstream 4/6B |
| Reverse proxy & security (`/proxy`, `/security`) | Pending | Workstream 4/6B |
| Users, roles, settings, appearance (`/settings/*`) | Pending | Workstream 4/6A |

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
| `F-027` | P2 | Docs & Tooling | Discrepancies in `docs/{configuration-reference,operations-and-upgrades,docker-management,design-system}.md`; stale `deploy-setup.ts`. | Align docs with verified implementation (`SYSCRAFT_TRUST_PROXY`, `syscraft-database-password`, `/servers` UI labels, `#D91A8C`/typography/shared UI, containerized commands) and remove `deploy-setup.ts` + `deploy:setup` scripts. | Verified | Pending commit |
| `F-028` | P1 | UX & E2E / Servers | `/servers` (`LiveServers`) renders two separate server tables (`LiveServers` + `FleetOverview` below) with conflicting status (`Connected` vs `Unknown`), raw ISO timestamps, and breaks `monitoring.spec.ts:19` strict mode. | Unify `/servers` inventory into one authoritative live table with formatted timestamps, selection wiring, and `showInventoryTable={false}` on embedded `FleetManagementPanels`. | Verified | `bd4b73a` |
| `F-029` | P1 | Reliability & UX / Console | `server/infrastructure.ts:register()` does not map PG `23505` unique violation to `conflict`, showing `"internal error"` on duplicate `endpointRef`; `phase12.spec.ts` also fails when an existing server occupies `local`. | Check existing `endpointRef` & map PG `23505` to `ControlError('conflict')` with PGlite unit test; update `phase12.spec.ts` to reuse any existing registered server. | Verified | `bd4b73a` |
| `F-030` | P1 | Accessibility / Navigation | `NavLink` in breadcrumbs and nested routes inherits TanStack Router prefix matching, emitting multiple `<nav> a[aria-current="page"]` elements across nearly all routes. | Pass `activeOptions={{ exact: true }}` to ancestor/nav `NavLink` elements so `aria-current="page"` marks only the exact current page. | Verified | `6aef0cd` |

---

## 6. Performance Baseline & Measurements

Captured inside the development container via `bun ops/testing/perf-baseline.ts` before and after Workstream 3B:

| Metric | Pre-3B (`95459fd`) | Post-3B (working tree) | Notes |
| --- | --- | --- | --- |
| `agentStartupReadyMs` | `2045.34 ms` | `2106.75 ms` | Cold debug binary startup |
| `agentIdleRssMiB` / `agentPostRpcRssMiB` | `19.05` / `19.07 MiB` | `19.11` / `19.14 MiB` | Agent memory footprint |
| `agentStatusRpc` (p50 / p95 / max) | `0.17` / `0.34` / `1.50 ms` | `0.19` / `0.41` / `1.19 ms` | 100 calls over Unix socket |
| `agentMetricsRpc` (p50 / p95 / max) | `0.19` / `0.34` / `1.06 ms` | `0.20` / `0.38` / `1.04 ms` | 100 calls over Unix socket |
| `controlPlaneDbInitMs` | `1006.70 ms` | `1529.56 ms` | Cold PGlite DB init |
| `scaleFleetOverview.servers_10` (p50 / p95) | `1.34` / `1.44 ms` | `1.85` / `2.18 ms` | Projection narrowed on `fleetOverview` |
| `scale50Websites100ContainersFleetOverview` (p50 / p95) | `1.81` / `2.42 ms` | `1.95` / `2.27 ms` | Narrowed website/backup/security columns |
| `scale25FleetOpsList` (p50 / p95) | `0.98` / `1.24 ms` | `1.39` / `1.96 ms` | 20 runs |
| `scaleDatabaseInstancesList` (p50 / p95) | `0.33` / `0.48 ms` | `0.47` / `0.67 ms` | 20 runs |
| `controlPlaneRssDeltaMiB` | `57.88 MiB` | `47.90 MiB` | `-9.98 MiB` RSS delta after projection & query cleanup |

---

## 7. Verification & Review Pass Log

- **Baseline established:** `cd2e4918e047fe0b82779d36b1b093224b433f6f` (checks, lint, check-types, tests, build passing).
- **Workstream 4 Live E2E & Route Exploration:** `brand.spec.ts` 12/12 passed (`4` fixture-gated specs skipped); `monitoring.spec.ts:19` failed (`F-028`) and `phase12.spec.ts:43` failed (`F-029`); interactive Chromium crawl across 38 console routes at `1440x900` and `375x812` showed `0` page errors and `0` horizontal overflow (`0px`), confirming `F-017`, `F-018`, `F-024` and uncovering `F-030`.
- **Workstream 5C Verification (container):** `check_identity.py` (`0` references), Biome `410` files clean, `@syscraft/console` `check-types` clean, Vitest `72 passed (72)` test files, production `bun run build` clean.
- **Workstream 6A Verification (container):** `check_identity.py` (`0` references), Biome `412` files clean, `@syscraft/console` `check-types` clean, Vitest `74 passed (74)` test files / `183 passed (183)` tests (including `live.test.tsx`, `database-hosting.test.tsx`, `infrastructure.test.ts`), production `bun run build` clean.
- **Workstream 6B Verification (container):** `check_identity.py` (`0` references), Biome `412` files clean, `@syscraft/console` `check-types` clean, Vitest `74 passed (74)` test files / `184 passed (184)` tests, production `bun run build` clean.
- **Workstream 6C Verification (container):** `check_identity.py` (`0` references), Biome `418` files clean, `@syscraft/console` `check-types` clean, Vitest `74 passed (74)` test files / `186 passed (186)` tests (including `ConfirmPhrasePanel`/`ConfirmPhraseDialog` in `shared/ui.test.tsx`, `website-files.test.tsx`, `website-hosting.test.tsx`, `docker-management.test.tsx`, `backup-hosting.test.tsx`, `security-policy.test.tsx`), production `vite build` clean.
- **Workstream 6D Verification (container):** `check_identity.py` (`0` references), Biome `417` files clean, `python3 -m unittest discover -s scripts -v` (`1` test OK), `check-types` clean, Vitest `74 passed (74)` test files / `186 passed (186)` tests, production `vite build` clean.
- **Independent Review Pass 1:** Pending.
- **Independent Review Pass 2:** Pending.
