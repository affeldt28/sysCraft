> This guide describes explicit demo mode (`SYSCRAFT_MODE=demo`). For persistent live monitoring and authentication, see [the backend foundation guide](backend-foundation.md).

# Phase 2 UI prototype

## Running without infrastructure

```sh
bun install
bun run --filter web dev
```

Open http://127.0.0.1:3000. No `.env`, credentials, Rust installation, or running
agent is needed for the prototype. If an agent token is supplied, the existing
validation still applies. The dashboard's optional live-agent check uses the
existing server-side client; it never gates simulated resources or operations.
The root `bun run dev` command continues to start both the web and Rust services,
so that command still requires the Phase 1 agent prerequisites and token.

## Screens and workflows

- Overview: resource counts, deterministic CPU/memory/disk/network data, service
  health, activity, optional live status, and creation shortcuts.
- Websites: searchable/sortable/paginated list, status filters, row/context menus,
  bulk actions, six-step creation wizard, overview, runtime/resource/environment
  settings, domains, mock backups/restores, and searchable logs.
- Containers: list, image/port/volume/environment configuration, creation,
  lifecycle controls, overview, logs, and settings.
- Servers: inventory, three-step add wizard with selectable success/failure
  connection simulation, system overview, metrics, services, and settings.
- PHP versions: centralized per-server demo installations, removal, defaults, usage
  links, and website runtime selection. In-use and default versions cannot be removed.
- Databases: MariaDB/PostgreSQL previews, creation, application/server assignment,
  overview, mock users/privileges, backups, settings, and delete confirmation.
- Backups: central records, progress, restore confirmation, schedule/retention
  configuration, storage destinations, and individual backup details.
- Security: overview, deterministic event chart, category filters, mock blocking
  decisions, timeline, and protection preferences. No CrowdSec requests are made.
- Activity and notifications: filters, event details, related-resource navigation,
  read state, mark all read, delete confirmation, and a notification-bell popover.
- Settings: application/profile preferences, date locale and time display, theme,
  sidebar preferences, mock users, password-change preview, fixed invalid API
  placeholders, and advanced preferences.

All 43 documented page patterns are registered with TanStack Router. Each detail
page uses the same application shell; no separate feature-specific architecture
or API server has been introduced. Unknown resource IDs show a useful empty state.
Table name links open resources, column headers sort, and right-click menus expose
the same actions as row menus. Mobile tables scroll horizontally, and sidebar
navigation becomes an accessible drawer. Global search also opens with Cmd/Ctrl+K.

## State and service boundary

`src/lib/mock/types.ts` defines typed resources and related records.
`data.ts` contains deterministic fixtures and is imported only by the mock service.
`MockService` exposes list/get/create/update/delete/lifecycle methods plus focused
domain, backup, service, notification, security, and settings operations.
`MockProvider` creates one service instance per mounted application. React subscribes
to immutable snapshots with `useSyncExternalStore`. Feature screens access state
through that provider; they never import fixture arrays directly.

Changes survive client-side navigation but intentionally reset on a full page
refresh or new browser session. A newly created resource link therefore becomes
an empty state after refresh. This is deliberate in-memory prototype behavior.
Only theme and sidebar preferences use browser storage; no resource data, mock
password form values, API placeholders, or agent credentials are persisted there.
Date/time preferences apply to displayed timestamps using UTC. English and German
are date-format locales; the interface copy remains English.

Mutations update related views together. Website creation may add an associated
container. Lifecycle changes keep those records in sync. Website deletion also
removes its domains, associated container, schedule references, and database
application links. A server cannot be deleted while it has assigned resources.
Historical backup records can remain after deletion, but restore is disabled when
the source no longer exists. Storage destinations referenced by records/schedules
cannot be removed. Activity and notification changes are reflected throughout the
shell, lists, and dashboard counts.

## Shared UI

Shared shadcn-style components in `components/shared` wrap Radix dialog,
alert-dialog, dropdown, context-menu, and popover primitives alongside the existing
Button. Shared page headers, cards, badges, usage bars, form fields/forms, table,
empty state, toast feedback, timestamps, tabs, log viewer, and timeline keep the
features consistent. The confirmation primitive traps focus, supports keyboard
navigation, and keeps errors visible when an operation is rejected.

Recharts visualizations use deterministic datasets with functional 1h/24h/7d
selectors. Chart animations are disabled; the rest of the UI respects reduced
motion preferences. Color is supplemented with status text.

## Deliberate limits and future integration

Every infrastructure-looking operation is a local simulation with explicit feedback.
Backups do not protect data, security decisions do not block traffic, connection
checks do not open sockets, and role settings do not enforce permissions.
API placeholders are the fixed string `demo_placeholder_not_a_token`, never
working credentials. Password-change forms accept only designated demo values and
clear them after simulated success. Real server-configuration export is disabled
with an explanation because it needs a real backend. No sign-in/out controls are
shown because authentication is not implemented.

Replace `MockService` methods with backend adapters when real infrastructure support
is introduced. Preserve the snapshot/subscription contract or add an asynchronous
query layer at that boundary; feature components do not need fixture knowledge.
The existing `agent.functions.ts` server function and versioned API contract remain
the starting point for authenticated server-to-server communication. Do not call
privileged agent APIs directly from React components.

## Verification

Use `bun run lint`, `bun run check-types`, `bun run test`, and `bun run build` from
the root to include both Rust and web checks. Rust tools are still required for
those full-workspace commands. Web-only checks use `bun run --filter web` followed
by `check-types`, `test`, or `build`; `bun run check` checks Biome only.

Vitest uses Happy DOM for representative UI interactions under Bun, plus service
unit tests and the existing agent-boundary tests. Coverage includes wizard
validation and navigation, table filtering/sorting/pagination/selection, destructive
confirmation, settings updates, theme synchronization, resource relationships,
backup/restore guards, and session isolation. Browser verification covers all
43 direct page patterns and representative desktop/mobile workflows.

## PHP runtime management

Open **PHP versions** in the sidebar (`/php`). The catalog is deterministic demo data.
Installations and defaults are tracked per server. Installation/removal shows simulated
progress and never contacts a server. Website creation and settings offer only versions
installed on the assigned server; changing servers selects that server’s default.
Changing a default affects new sites only. Migrate websites and choose another default
before removing a version. Website PHP changes also update associated mock container
images. All runtime changes reset on refresh with the rest of the mock workspace.

## Shared database instances

Database creation selects an existing central MariaDB or PostgreSQL instance from
`MockState.databaseServers`. The new record represents a logical database/schema,
not an instance, process, or container. Engine, version, host, port, and physical
server are inherited from that instance. Names are unique within an instance.
Creating and deleting databases leave container inventory and central instances
unchanged. Database pages expose connection details, users, settings, and backups;
individual databases have no process start/stop/restart controls. Moving a database
between instances requires a migration and is deliberately unavailable here.
The existing central instances are seeded demo services; no real SQL is executed.
