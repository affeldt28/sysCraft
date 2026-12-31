# Accessibility

SysCraft aims to be usable with keyboards, screen readers, zoom, reduced-motion
preferences, and light or dark display themes. This document describes our
accessibility target, what is currently implemented, known limitations, and how
to report barriers.

## Target Standard & Status

- **Target:** [WCAG 2.2 Level AA](https://www.w3.org/TR/WCAG22/) for the
  SysCraft web console (`apps/console`), aligned with
  [Brand guidelines](docs/brand/BRAND_GUIDELINES.md).
- **Status:** Pre-release. SysCraft has automated structural and regression
  checks in place, but has **not** yet completed a formal third-party
  accessibility audit or certification (such as a VPAT/ACR).

## Implemented Practices

### Landmarks, Structure, and Navigation

- Authenticated pages render inside a single `<main>` landmark with a
  skip-to-content link.
- Primary navigation (`Main navigation`) and breadcrumbs use semantic `<nav>`
  landmarks with descriptive labels and `aria-current="page"` on the single
  active route.
- Pages maintain a clear heading hierarchy with a single `<h1>` per view.

### Keyboard Navigation and Focus Management

- The desktop sidebar, mobile navigation sheet (`<768px`), dialogs,
  confirmation panels, and searchable selects are keyboard operable.
- Global search opens with `Ctrl+K` / `⌘K`, supports `ArrowUp`/`ArrowDown`
  navigation and `Enter` selection, resets stale queries on close, and closes
  with `Escape`.
- Focus uses visible `2px` solid outlines driven by the `--focus` token and is
  restored to the triggering control when dialogs and navigation sheets close.

### Themes, Color, and Contrast

- Light (Porcelain), Dark (Carbon/Graphite), and System
  (`prefers-color-scheme`) themes are supported and persisted in the browser.
- Design tokens in `apps/console/src/styles/globals.css` target WCAG 2.2 AA
  contrast ratios (`4.5:1` for normal text, `3:1` for large text and non-text
  UI controls), with distinct accent text shades for light (`#B81575`) and dark
  (`#F472B6`) modes.
- Semantic status indicators (`Success`, `Warning`, `Error`, `Information`) are
  paired with text labels or icons rather than color alone.

### Motion and Responsive Reflow

- UI transitions are restrained (`150–250ms`) and respect
  `prefers-reduced-motion: reduce`.
- Core console routes are verified across viewports from `320px` to `1920px` in
  both light and dark themes without horizontal page overflow.

### Forms, Feedback, and Internationalization

- Form inputs use persistent labels, explicit error messages with
  `role="alert"`, and confirmation dialogs for destructive actions.
- Interactive icon-only controls provide accessible names via `aria-label`.
- The console supports English (`en`) and German (`de`) translations via
  Paraglide.

## Known Limitations

- Formal third-party WCAG 2.2 AA auditing and screen-reader testing across every
  route and state have not been completed yet.
- Automated Playwright checks (`apps/console/e2e/ux-a11y.spec.ts` and
  `apps/console/e2e/brand.spec.ts`) verify core routes and structural rules
  (landmarks, headings, active nav, named controls, labeled inputs, overflow,
  focus restoration, reduced motion), not exhaustive assistive-technology
  compatibility across the entire application.
- Dense operational views—including streaming logs, CLI output, complex data
  tables, and resource charts—may still present usability gaps for screen
  readers or high zoom levels.

## Testing and Contributor Expectations

For UI changes, contributors should:

- Run the Playwright accessibility and brand suites inside the container
  environment (`apps/console/e2e/ux-a11y.spec.ts` and
  `apps/console/e2e/brand.spec.ts`).
- Manually verify keyboard-only navigation, visible focus rings, focus
  restoration on dialogs/sheets, both light and dark themes,
  `prefers-reduced-motion`, narrow layouts (down to `320px`–`390px`), and proper
  form labels and `role="alert"` error messages.
- Follow color, typography, and motion rules in
  [Brand guidelines](docs/brand/BRAND_GUIDELINES.md).

## Feedback and Reporting Barriers

If you encounter an accessibility barrier in SysCraft, report it in either of
these ways:

1. **GitHub Issue (preferred):** Open an
   [Accessibility issue](https://github.com/affeldt28/sysCraft/issues/new?template=accessibility_issue.yml).
2. **Email:** Contact the maintainer at
   [code@affeldt.dev](mailto:code@affeldt.dev) if using GitHub Issues is a
   barrier or you prefer a direct message.

Helpful details to include:

- The affected page, route, or component
- The browser, OS, theme (`light`/`dark`/`system`), language (`en`/`de`), zoom
  level, and any assistive technology (e.g., NVDA, VoiceOver, Orca, keyboard
  only)
- Steps to reproduce the barrier and its impact
- The behavior you expected
