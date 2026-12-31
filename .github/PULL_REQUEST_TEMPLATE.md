## Summary

<!-- Briefly describe what changed and why. Link related issues (e.g. `Closes #123` or `Refs #456`). -->

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactor / maintenance
- [ ] Documentation
- [ ] Accessibility / UI
- [ ] Security / hardening
- [ ] Breaking change

## Affected Areas

- [ ] Console UI / i18n (`apps/console`)
- [ ] Control-plane API / database schema (`apps/console/src/lib/server`)
- [ ] Rust agent (`apps/agent`)
- [ ] Installer / Docker / ops (`install.sh`, `ops/`, `Dockerfile`, `compose.yaml`)
- [ ] Documentation / GitHub (`docs/`, `README.md`, `.github/`)

## Verification

<!-- List the containerized commands you ran and their results. Do not run project scripts directly on the host. -->

- [ ] `sh syscraft check` (identity + Biome)
- [ ] `sh syscraft lint` (Biome + rustfmt + Clippy)
- [ ] `sh syscraft check-types`
- [ ] `sh syscraft test`
- [ ] `sh syscraft build`
- [ ] `bun ops/release/check-version.ts` / `bun ops/release/generate-sbom.ts --check` (if versions/lockfiles changed)
- [ ] Playwright E2E (`brand.spec.ts` / `ux-a11y.spec.ts` / relevant feature specs)
- [ ] `python3 ops/brand/verify_assets.py -v` (in container, if logo/font assets or primary tokens changed)

## UI & Accessibility (if applicable)

- [ ] Attached sanitized light and dark mode screenshots (no mock records, credentials, or private data)
- [ ] Verified keyboard navigation, visible focus outlines, and dialog/sheet focus restoration
- [ ] Verified `prefers-reduced-motion` and narrow viewports (`320px`–`390px`) without horizontal overflow
- [ ] Updated English (`en`) and German (`de`) Paraglide messages in `apps/console/messages/`

## Checklist

- [ ] Canonical `SysCraft` / `sysCraft` / `syscraft` identity preserved (no previous-name references)
- [ ] No secrets, credentials, review sessions, or production data committed
- [ ] If `apps/console/src/lib/server/db/schema.ts` changed, updated the single fresh-install baseline via `bun run --filter web db:generate` (inside container) and tested `db:init`
- [ ] Relevant documentation updated alongside behavioral/config changes
- [ ] AI-assisted commits include the `Co-Authored-By` trailer required by `AGENTS.md`
