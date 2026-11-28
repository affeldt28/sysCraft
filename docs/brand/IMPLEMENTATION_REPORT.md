> This visual audit predates the clean-break identity migration. Naming, paths and
> package contracts are now governed by [the identity migration report](IDENTITY_MIGRATION_REPORT.md).
> Validation results below describe the earlier visual audit.
> The migration follow-up passed real hosting and HTTPS S3 restore after correcting
> test-fixture assumptions, and both specialized browser cases passed separately
> with fresh databases. See the linked migration report for current results.

# SysCraft implementation and visual quality report

## Implementation and scope

Refined the existing React/TanStack application and shared Radix components.
The visual refinement preserved workflows, authorization, authentication and
validation. The subsequent authorized clean-break migration renamed internal
identifiers, configuration and paths; see the migration report linked above.
No framework or application dependency was added. No deployment or commit was
performed; existing staged work was preserved.

### Design token mapping

`apps/console/src/styles/globals.css` remains the single runtime token system.
The supplied `docs/brand/tokens.css` is a reference, not a second imported theme.

| Brand reference | Runtime use |
| --- | --- |
| Craft 600, exactly `#D91A8C` | `--craft-600` and `--primary` |
| Craft variants | Hover, selected surfaces and accessible accents |
| Carbon / Graphite | Dark backgrounds, cards and panels |
| Porcelain / white | Light backgrounds and cards |
| Success / warning / error / info | Separate semantic foregrounds and surfaces |
| Radius scale | Controls 6px, cards 8px, dialogs 12px |
| Focus / disabled | Visible focus and readable neutral disabled states |

Magenta is restrained and does not replace functional status colors. Shared
buttons, fields, tables, menus, dialogs, tabs, badges, chart legends, resource
indicators and empty/error/loading states use semantic tokens. Shadows are
restrained; modal blur was removed. Charts have named series and differentiated
line patterns as well as colors. Responsive gutters, captions and navigation
spacing were refined without changing workflows.

### Typography and assets

Space Grotesk is locally hosted for branding and headings, Inter for interfaces
and body text, and JetBrains Mono for code, configuration, logs and terminals.
Variable WOFF2 assets, OFL notices, pinned upstream URLs and SHA256 hashes are in
`apps/console/public/fonts/`; see its `README.md` and `SOURCES.json`. No external
runtime font service is used. Inter retains its intended interface role.

`BrandLogo` supports automatic or explicit light/dark themes, full wordmark,
icon-only/collapsed navigation and authentication presentation. Missing variants
were derived from the supplied official symbol with unchanged symbol geometry.
The exact `sysCraft` wordmark is outlined from Space Grotesk, avoiding SVG font
dependencies. Monochrome variants use the same layout. Favicon and icon retain
the supplied identity. Sources are in `docs/brand/`, runtime assets in
`apps/console/public/brand/`.

Existing theme keys, system preference behavior and persistence remain intact.
Live settings exposes the existing appearance selector. Mobile drawer focus
restoration, responsive gutters, footer wrapping and control captions were
refined. Permanent guidance in `AGENTS.md` references the existing brand sources,
shared tokens and components; the managed Turborepo instructions remain intact.

## Modified files

The repository diff provides the complete inventory, including preserved earlier
branding work. Principal groups are:

- `apps/console/src/styles/globals.css`: typography, tokens, states and responsive rules.
- `apps/console/src/components/brand-logo.tsx`, theme controls, app shell and shared
  `ui/` components: identity, navigation, focus, selects and reusable states.
- Existing authentication, settings, management and chart screens under
  `apps/console/src/`: consistent identity, labels and shared styling.
- `apps/console/public/brand/`, `public/fonts/` and metadata: identity variants,
  favicon, local fonts, provenance and licenses.
- `apps/console/e2e/brand.spec.ts` and theme/select unit tests: regression coverage.
- `ops/brand/`: isolated real-environment launcher and five asset contracts.
- `docs/brand/`: source assets, capture harness, screenshots, findings and reports.
- `AGENTS.md` and `README.md`: permanent instructions and public identity.
- `ops/containers/prepare.ts`: one whitespace-only lint correction; no behavior change.

## Visual and accessibility findings

See [review instructions](review/README.md), [machine results](review/audit.json)
and [screenshots](review/INDEX.md). The final matrix contains **136 states** in
both themes at **1920, 1440, 1024, 768 and 390px**. It covers authentication,
dashboard, containers, forms, server charts, databases, settings, security,
notifications, navigation, menus, select dialogs and configuration editing.
Screenshots use actual isolated runtime data and real application responses,
not substituted mock features. Production data and browser sessions are excluded.

Final automated results: **zero axe WCAG A/AA violations and zero detected
horizontal overflow**. Space Grotesk and Inter decoded locally; configuration
views also report JetBrains Mono. Human inspection covered desktop/mobile
authentication, navigation, tables, forms, charts and both themes.

Resolved findings include a blank select placeholder, invalid listbox nesting,
menu focus hiding, lost implicit field labels, early hydration clicks, weak
control boundaries, washed-out disabled buttons and compact/mobile spacing.
Initial findings and a before screenshot remain under `review/`.

The searchable select previously nested a search input in a listbox. Its internal
popup now uses existing Radix Popover with a separate labeled listbox. Its public
contract, native form serialization, required validation and wrapping labels are
preserved and regression tested. Keyboard navigation skips disabled options.
The trigger waits for hydration, preventing lost early clicks. Dropdown/context
menus no longer leave focus in an aria-hidden background.

Keyboard tests cover selection, required-field focus, disabled options, mobile
drawer focus restoration and theme preference persistence. Focus is visible,
semantic states have text labels, and reduced-motion rules suppress repeated
animation. Primary color stays exact; accent variants support readable states.

These are supporting checks, **not full WCAG 2.2 AA certification**. Browser
review used Chromium. Other engines, screen-reader testing and a complete manual
assistive-technology audit remain limitations. Naming clearance and final logo
approval are not asserted.

## Containerized validation

All project code, build, tests and audit execution ran inside containers. Real
integration fixtures used a disposable Docker-in-Docker daemon, no host Docker
socket and no production service data. Service data stayed under
`/var/lib/syscraft/<service>` in temporary volumes. Heavy operations ran sequentially.

| Check | Result |
| --- | --- |
| Production Vite client/server build | Passed on final source |
| TypeScript and repository Biome lint/format | Passed on final source; 264 files checked |
| Console unit tests | 101 passed across 37 files on final source, including theme/select regressions |
| Brand asset contracts | 5 passed |
| Installer tests | 6 passed |
| Rust workspace | 64 passed; 7 fixture-dependent ignored in ordinary run |
| Rust formatting / Clippy with warnings denied | Passed |
| Real Docker lifecycle | Passed |
| GitHub deployment integration | 2 passed |
| Managed database integration | 2 passed, including WordPress persistence |
| Security integration | 2 passed with real CrowdSec/Traefik |
| Native database authentication/TLS/authorization | Passed |
| Local encrypted backup restore/policy isolation | Passed |
| Brand Playwright matrix | 10 passed |
| Existing monitoring browser workflow | Passed |
| Existing PostgreSQL browser workflow | Passed in fresh fixture |
| Existing WordPress browser workflow | Passed in fresh fixture |
| Rendered visual/axe matrix | 136 states; zero detected violations or overflow |

### Integration limitations

The raw hosting integration assertion at
`apps/console/other/test-hosting.ts:199` expected `traefik:v3.7.15` but received
immutable digest `sha256:7c0b0dc249c40e4f5edd4e5827cc4b634879e14a89da53d675ae9248ecac819a`.
That run failed; no API/image contract was changed to force a pass. Separate real
managed-database and WordPress browser workflows passed.

The HTTPS S3 backup fixture did not finish within the review's 300-second bound;
its backend per-operation timeout is 480 seconds. This is not reported as passed
or as a proven product regression. Tool verification and local backup passed.

A combined PostgreSQL-then-WordPress browser run encountered a fresh MariaDB
resource-catalog lookup failure. Both scenarios subsequently passed individually
in fresh fixtures; the combined-fixture isolation/race limitation remains. No
security/setup guards were weakened. The brand fixture signs in once and retains
cookies only in memory, respecting existing authentication throttling.

## Deviations and remaining decisions

Missing logo variants were derived conservatively as authorized. Functional architecture and security behavior were retained. Canonical package,
configuration and storage naming now follow the clean-break migration report.
No existing private secrets or user data were changed. Remaining work is broader browser/assistive
technology coverage and investigation of the disclosed integration limitations.

### Final check commands

Executed sequentially in the development worker at `/workspace`:

```sh
bun run check
bun run --filter web check-types
bun run --filter web test --maxWorkers=1
bun run --filter web build
python3 ops/brand/verify_assets.py
```

Earlier backend checks used `cargo test --workspace --locked`,
`cargo fmt --all -- --check`, and
`cargo clippy --workspace --all-targets --locked -- -D warnings` inside containers.
The production result above is the application build; a new production Docker
image was not built or deployed for this audit. Disposable review workers,
Docker-in-Docker fixture volumes and the temporary tooling image were removed
after evidence was saved; existing user containers/images were retained.
