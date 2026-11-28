# Container execution and storage

## SysCraft product identity

Before changing user-facing UI, read `docs/brand/BRAND_GUIDELINES.md` and
`docs/brand/IMPLEMENTATION_REPORT.md`. The product is **SysCraft**; the wordmark is
**sysCraft**. Keep the primary brand color exactly `#D91A8C`.

Use the existing runtime tokens in `apps/console/src/styles/globals.css`, adapted
from `docs/brand/tokens.css`; do not create a parallel palette. Use Space Grotesk
for branding/major headings, Inter for interface/body text, and JetBrains Mono for
code/logs/configuration. Fonts are served locally with license notices retained.
Reuse `BrandLogo` and the assets in `apps/console/public/brand` for all logo modes.
Reuse shared components, semantic status colors and existing theme preferences.

Preserve APIs, routes, permissions, authentication, configuration, storage paths
and internal `ferrix` identifiers. Do not turn brand concepts into feature claims.
Validate both themes, visible keyboard focus, reduced motion, contrast and narrow
layouts. Save sanitized visual evidence in `docs/brand/review/`. Naming clearance
and final logo approval remain separate from implementation.
Run `python3 ops/brand/verify_assets.py -v` inside the development container when
changing logo/font assets or primary tokens. Run the existing Playwright brand
regressions for responsive or theme changes; do not substitute mock records for
live screenshots. Never commit review sessions, credentials or production data.

Run all application code, builds, migrations, tests and dependency installation
inside containers. Do not run Bun, Node, Cargo, Rust or project scripts directly
on the host. Use `sh ferrix dev`, `sh ferrix setup`, and `sh ferrix <check>`;
the host launcher performs only shell orchestration and Docker CLI calls.

Persist service data through host bind mounts under `/srv/ferrix/<service>`.
The agent must see `/srv/ferrix` at the same absolute path as the Docker host.
Do not silently replace or migrate existing volumes. See
`docs/production-deployment.md` for service directories and migration boundaries.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
