# Contributing to SysCraft

Thank you for contributing to SysCraft. This guide covers how to report issues,
run the containerized development environment, and submit changes that pass CI.

## Before You Start

- Read and follow our [Code of Conduct](CODE_OF_CONDUCT.md).
- SysCraft is licensed under the [MIT License](LICENSE.md). By submitting a
  contribution, you agree that it will be licensed under the same terms.
- Review [Accessibility](ACCESSIBILITY.md) before changing user-facing UI.
- **Pre-release policy:** SysCraft is currently pre-release. Prefer clean
  implementations over legacy aliases, compatibility wrappers, deprecated
  configuration keys, or redundant migration layers. Keep fresh installations
  working, and never reset existing databases or delete user data automatically.
- **Canonical identity:** Use `SysCraft` (product), `sysCraft` (wordmark),
  `syscraft` (identifiers), `SYSCRAFT_` (environment variables), and `@syscraft`
  (package scope). Do not introduce previous-name references anywhere in source,
  docs, or configuration.

## Reporting Bugs & Security Issues

- **Bugs, features, accessibility, and docs:** Open an issue using the matching
  template in [GitHub Issues](https://github.com/affeldt28/sysCraft/issues/new/choose).
  Redact secrets, tokens, passwords, private host paths, and production data.
- **Security vulnerabilities:** Do **not** open a public issue. Report security
  issues privately via
  [GitHub Security Advisories](https://github.com/affeldt28/sysCraft/security/advisories/new)
  or email [code@affeldt.dev](mailto:code@affeldt.dev).

## Containerized Development Environment

Run all application code, builds, migrations, tests, and dependency installation
inside containers. Do not run Bun, Node, Cargo, Rust, or project scripts
directly on the host.

**Prerequisites:** Docker Engine and Docker Compose with Watch support.

Start the development environment:

```sh
sh syscraft dev
```

Open `http://127.0.0.1:3000` and create the initial administrator account.
Development state persists under the ignored `.sysCraft/` directory.

### Host Launcher Commands

| Command | Purpose |
| --- | --- |
| `sh syscraft dev` | Start the console and agent with Compose Watch |
| `sh syscraft check` | Run canonical identity check and Biome checks |
| `sh syscraft lint` | Run Biome, `rustfmt`, and Clippy |
| `sh syscraft format` | Apply Biome and `rustfmt` formatting |
| `sh syscraft check-types` | Check TypeScript and Rust types |
| `sh syscraft test` | Run console and Rust tests |
| `sh syscraft build` | Build the console and Rust workspace |
| `sh syscraft stats --write` | Refresh build statistics |
| `sh syscraft stats --check` | Verify build statistics are synchronized |

See `.editorconfig` and `biome.json` for formatting rules (tabs for code,
2-space indentation for YAML, LF line endings).

## Repository Layout

| Path | Description |
| --- | --- |
| `apps/console` | Web console (TanStack Start, React, TypeScript, Tailwind CSS, Radix UI, Paraglide i18n) |
| `apps/agent` | Privileged host agent (Rust, Tokio, Axum, Bollard) |
| `packages/` | Shared workspace packages (e.g., `@syscraft/api-contract`) |
| `tooling/` | Internal workspace tooling |
| `ops/` | Deployment, brand verification, release, stats, and integration test scripts |
| `docs/` | Architecture, hosting, security, operations, and brand documentation |

See [Architecture](docs/architecture.md) for trust boundaries between the
console and agent, and [Backend setup](docs/backend-foundation.md) for
authentication and enrollment.

## Database Schema Changes

During pre-release development, SysCraft maintains a single generated
fresh-install database baseline derived from
`apps/console/src/lib/server/db/schema.ts`.

Run these commands **inside the development container**:

```sh
bun run --filter web db:generate
bun run --filter web db:init
```

`db:generate` replaces the baseline rather than appending upgrade history.
Preserve constraints, test repeated initialization, and never reset existing
databases automatically.

## UI, Brand, i18n, and Accessibility

Before modifying user-facing UI, read:

- [Brand guidelines](docs/brand/BRAND_GUIDELINES.md)
- [Design system](docs/design-system.md)
- [Accessibility](ACCESSIBILITY.md)

Guidelines for UI contributions:

- Keep the primary brand color `#D91A8C` (Craft Magenta) and use runtime tokens
  in `apps/console/src/styles/globals.css`. Do not introduce a parallel palette.
- Use `BrandLogo` and existing assets in `apps/console/public/brand`.
- Keep local fonts (`Space Grotesk`, `Inter`, `JetBrains Mono`) and their
  license notices intact.
- Keep English (`en`) and German (`de`) Paraglide message catalogs in
  `apps/console/messages/` updated for user-facing strings.
- Validate light and dark themes, visible keyboard focus, reduced motion,
  contrast, and narrow viewports.
- When changing logo/font assets or primary tokens, run inside the development
  container:

  ```sh
  python3 ops/brand/verify_assets.py -v
  ```

- Run the Playwright regressions (`apps/console/e2e/brand.spec.ts` and
  `apps/console/e2e/ux-a11y.spec.ts`) for theme, responsive, or accessibility
  changes. Do not substitute mock records for live screenshots.
- Never commit review sessions, credentials, or production data.

## Commit Conventions & Attribution

Write commit messages using Conventional Commits:

```text
<type>(<optional-scope>): <short imperative summary>
```

Common types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`.

### AI-Assisted Commits

When committing with an AI coding agent, append a `Co-Authored-By` trailer:

```text
Co-Authored-By: <Agent Name> (<model-id>) <email>
```

Examples:

- `Co-Authored-By: OpenAI Codex (gpt-6.2-sol) <codex@openai.com>`
- `Co-Authored-By: GitHub Copilot (<model-id>) <copilot@github.com>`
- `Co-Authored-By: Claude (<model-id>) <noreply@anthropic.com>`
- `Co-Authored-By: Antigravity (<model-id>) <176961590+gemini-code-assist[bot]@users.noreply.github.com>`

### Human Contributor Credits

`contributors/credits.json` is generated from Git history by CI. Contributors
who want a custom display name, profile URL, or role can add an opt-in
`[[people]]` entry to `contributors/people.toml` in a commit authored with
their matching Git email or GitHub username.

## Pull Request Process

1. Create a focused branch from `main` and keep changes scoped to one logical
   change.
2. Run relevant containerized checks (`sh syscraft check`, `sh syscraft lint`,
   `sh syscraft check-types`, `sh syscraft test`, `sh syscraft build`).
3. If you change versions or lockfiles, verify version consistency and SBOM
   reproducibility inside the development container:

   ```sh
   bun ops/release/check-version.ts
   bun ops/release/generate-sbom.ts --check
   ```

4. For UI changes, attach sanitized light and dark mode screenshots (and note
   mobile/narrow layout checks).
5. Update documentation alongside behavioral or configuration changes.
6. Complete the pull request template (`.github/PULL_REQUEST_TEMPLATE.md`) and
   ensure all checks in `.github/workflows/ci.yml` pass before merge.
