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

SysCraft is the exclusive first-party identity. Use `syscraft`, `SYSCRAFT_`,
`@syscraft`, `SysCraft` and `sysCraft` for identifiers in their respective styles.
Do not introduce previous-name aliases or compatibility paths. Preserve application
features, API behavior, authorization and authentication security. Do not turn brand concepts into feature claims.
Validate both themes, visible keyboard focus, reduced motion, contrast and narrow
layouts. Save sanitized visual evidence in `docs/brand/review/`. Naming clearance
and final logo approval remain separate from implementation.
Run `python3 ops/brand/verify_assets.py -v` inside the development container when
changing logo/font assets or primary tokens. Run the existing Playwright brand
regressions for responsive or theme changes; do not substitute mock records for
live screenshots. Never commit review sessions, credentials or production data.

Run all application code, builds, migrations, tests and dependency installation
inside containers. Do not run Bun, Node, Cargo, Rust or project scripts directly
on the host. Use `sh syscraft dev`, `sh syscraft setup`, and `sh syscraft <check>`;
the host launcher performs only shell orchestration and Docker CLI calls.

Configuration belongs in `/etc/syscraft`, persistent service data in
`/var/lib/syscraft/<service>`, and transient sockets in `/run/syscraft`.
Use `/var/log/syscraft` only when file logging is needed; existing services log
to container stdout/stderr. Do not invent a service or extra directory.
Run `python3 ops/brand/check_identity.py` inside a container with every repository check.
The identity check has no allowlist: do not retain obsolete names in audit records,
documentation, ignore rules or source. Preserve required third-party legal notices.
The agent must see `/var/lib/syscraft` at the same absolute path as the Docker host.
Do not silently replace or migrate existing volumes. See
`docs/production-deployment.md` for service directories and migration boundaries.

## Project Identity and Pre-release Policy

SysCraft is the exclusive canonical first-party
identity of this project.

- Product name: SysCraft
- Wordmark: sysCraft
- Internal identifiers: syscraft
- Uppercase identifiers: SYSCRAFT
- Package scope: @syscraft
- Environment variable prefix: SYSCRAFT_
- Primary brand color: #D91A8C

### Pre-release development

SysCraft is currently a pre-release project.

Backward compatibility with previous development
installations is not required unless explicitly
requested.

Prefer clean implementations over:

- Legacy aliases
- Compatibility wrappers
- Deprecated configuration keys
- Redundant migration mechanisms
- Obsolete internal identifiers

Breaking changes to development installations are
acceptable when they improve architecture, security
or maintainability.

Fresh installations must remain functional.

During pre-release development, maintain one generated fresh-install database
baseline from `apps/console/src/lib/server/db/schema.ts`. Run `db:generate` inside
the development container; it replaces the baseline rather than adding upgrade
history. Preserve constraints and test repeated initialization. Never reset
existing databases automatically.

Never delete existing user data without explicit
authorization.

### Legacy identity

Do not introduce references to the previous project
identity in first-party code, configuration,
documentation or deployment resources.

Required legal attribution and legitimate historical
records must be preserved.

### Brand compliance

Follow the guidelines in:

- docs/brand/BRAND_GUIDELINES.md
- docs/brand/LLM_INSTRUCTIONS.md
- docs/brand/tokens.css

### Commit attribution and build stats

When creating git commits with an AI coding agent, append a `Co-Authored-By`
trailer using `<Agent Name> (<model-id>)` and the provider's official email
(falling back to the official GitHub bot noreply ID when none exists):

```text
Co-Authored-By: <Agent Name> (<model-id>) <email>
```

Examples:

- OpenAI Codex: `Co-Authored-By: OpenAI Codex (gpt-6.2-sol) <codex@openai.com>`
- GitHub Copilot: `Co-Authored-By: GitHub Copilot (<model-id>) <copilot@github.com>`
- Claude Code: `Co-Authored-By: Claude (<model-id>) <noreply@anthropic.com>`
- Antigravity / Gemini: `Co-Authored-By: Antigravity (<model-id>) <176961590+gemini-code-assist[bot]@users.noreply.github.com>`

Keep `docs/build-stats-baseline.json`, `docs/build-stats.md`,
`apps/console/src/lib/build-stats.generated.json` and the `Build stats` section
of `README.md` synchronized inside the development container with
`sh syscraft stats --write` (and verify with `sh syscraft stats --check`).
When running `sh syscraft stats --write` on a developer workstation, the launcher
automatically mounts local coding-agent session logs read-only (Antigravity,
OpenAI Codex, Claude Code) so `ops/stats/build_stats.py` updates aggregate
per-model `sessions`, `turns`, and `tokens` in `docs/build-stats-baseline.json`
monotonically while computing commits and line diffs directly from git trailers.
Agents should refresh build stats with `sh syscraft stats --write` when wrapping
up work or updating stats; never record private host paths, session identifiers,
credentials or obsolete project names in stats files.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
