# Console design

The console uses SysCraft design tokens derived from `docs/brand/BRAND_GUIDELINES.md` and `docs/brand/tokens.css`, with primary brand color Craft Magenta (`#D91A8C`), neutral slate dark mode (`Carbon` / `Graphite`), soft porcelain light mode (default), and semantic status colors (`Success`, `Warning`, `Error`, `Information`) always paired with text labels or icons.

The canonical runtime tokens are in `apps/console/src/styles/globals.css`. Branding assets are served from `apps/console/public/brand` through `BrandLogo`. Typography is served locally from `apps/console/public/fonts` with license notices retained: `Space Grotesk` for branding and major headings, `Inter` for interface and body text, and `JetBrains Mono` for code, logs, and technical configuration.

Shared console primitives in `apps/console/src/components/shared/ui.tsx` standardize common interaction patterns across features: `PageHeader`, `Card`, `DataTable`, `Badge` / `StatusBadge`, `Tabs`, `Modal`, `FormField`, `FieldsForm`, `ErrorState`, `LoadingState`, `CopyButton`, `ConfirmDialog`, `ConfirmPhrasePanel`, and `ConfirmPhraseDialog`.

Layout uses `24px` between page sections (`20px` on mobile), `20px` between cards, `20px` card body padding, and `32px` page gutters (`16px` on mobile). The shared page container owns section spacing so adjacent live panels cannot touch or accumulate competing margins. Card headers have their own padding and border without negative margins into the card body.

Run checks and builds inside a container with `sh syscraft check-types` and `sh syscraft build`.
