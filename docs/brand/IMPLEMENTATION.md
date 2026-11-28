> Internal naming and paths are superseded by [the clean-break identity migration](IDENTITY_MIGRATION_REPORT.md).

# SysCraft application identity

The [final refinement report](IMPLEMENTATION_REPORT.md) and [committed visual
review](review/README.md) supersede the initial asset/font limitations and
validation notes below. Space Grotesk and JetBrains Mono are now bundled locally;
full and icon-only SVG variants derive from the official symbol and use an
outlined wordmark. The previously reported import-spacing lint issue was fixed
without changing production behavior.

The implementation applies this kit to the existing React/TanStack console and
its Tailwind/shadcn-style components. Scope includes shared navigation, forms,
buttons, cards, tables, dialogs, charts, feedback, authentication, appearance
settings, favicon, metadata and visible product references. Existing preview and
live screens share the same styles. There is no new marketing page or framework.

## Token mapping

`apps/console/src/styles/globals.css` is the single runtime token system, adapted
from this directory's `tokens.css`; the proposal stylesheet is not also imported.

| Brand token | Existing application role |
| --- | --- |
| Craft 600 / `#D91A8C` | `--primary` in both themes |
| Craft 700 | Primary hover; light accent text and focus |
| Craft 400 | Dark accent text and focus |
| Background / surface / surface hover | Background, card/popover, muted/secondary |
| Accent surface / text | Selected navigation, tertiary links and controls |
| Semantic text shades | Status labels, warnings, errors and information |
| Semantic base shades | Retained separately from accessible text colors |
| 6px / 8px / 12px | Buttons and inputs / cards / dialogs |

The existing `.dark` selector and `syscraft-theme` preference key remain. Appearance
settings adds System; existing explicit Light/Dark choices remain authoritative.
System changes and cross-tab preference updates are observed. Focus uses a solid
outline; control borders are stronger than decorative dividers for non-text
contrast. Charts use distinct line patterns and labels, alongside token colors.

## Conservative adaptations

- The supplied directory contains `icon.svg`, `favicon.svg`, and a white monochrome
  lockup, but lacks the referenced `logo-light.svg`, `logo-dark.svg` and
  `logo-mono-light.svg`. The application uses the supplied icon unchanged with a
  live `sysCraft` wordmark in theme foreground, rather than inventing or recoloring
  a missing lockup. Public copies live in `apps/console/public/brand`.
- No Space Grotesk or JetBrains Mono files are bundled. Headings use Space Grotesk
  when locally available, then the existing locally hosted Inter; code uses
  JetBrains Mono when available, then the platform monospace. Existing Inter font
  files and license notices are retained. No third-party font requests are added.
- The later clean-break identity migration updates packages, environment keys,
  ownership labels, persisted identifiers, authentication and storage paths.
  See `IDENTITY_MIGRATION_REPORT.md` for canonical naming and fresh-install checks.
  User-supplied installation names remain separate from the master wordmark.
- Product naming clearance and final logo approval remain separate decisions.

## Validation

All application execution, dependency tooling and browser checks ran in an
isolated container; production data, configuration and secrets were not mounted.

- Console formatter/linter: passed (`biome check apps/console/src apps/console/e2e
  docs/brand/tokens.css`). The supplied token file received formatting only.
- Type checks and production console build: passed.
- Console test suite: 37 files, 98 tests passed with `--maxWorkers=1`; the initial
  unrestricted run exhausted worker resources. The four focused theme tests also
  passed after the final hydration refinement.
- Chromium/axe WCAG A/AA checks: zero violations in 24 page states (Overview,
  Websites, Containers, Security, Appearance and Login, each at 1440px/390px in
  light/dark), plus the dark mobile navigation and global search dialog states.
  None of the 24 page states overflowed horizontally. Table content retains its
  own horizontal scrolling on narrow screens.
- Browser interaction checks: actual initial administrator setup and login with
  temporary PGlite storage; system color changes; explicit preference persistence
  after reload; keyboard skip link; keyboard opening/dismissing navigation and
  search dialogs. Setup now uses POST and the login page's existing hydration
  guard to prevent pre-hydration submissions containing credentials in a URL.
  The provisioning handler, validation and authorization rules are unchanged.
- Screenshots were captured and visually inspected for desktop/mobile and both
  themes, including authentication and open dialogs. Review artifacts are saved
  outside the checkout in `/private/tmp/syscraft-review` for this session.
- Repository-wide `bun run check` still reports an existing import-spacing error
  at `ops/containers/prepare.ts:3`. That production orchestration file was left
  untouched. The scoped console check passes.

Automated checks and representative visual inspection are not a complete WCAG
conformance certification. Dedicated heading/monospace font files, finalized
outlined logo variants, naming clearance and final logo approval remain separate
decisions; no licensing, edition or new capability claims were added.
