# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `133` (`+127,363` / `-45,315` lines across attributed history, excl. lockfiles)
- **Source code:** `69,258` lines (`67,840` non-blank across `352` files)
- **Production vs. test files:** `56,686` production lines (`281` files) · `12,572` test/verification lines (`71` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `82,048` lines (`483` files)
- **Recorded token volume:** `1,063,136,000` tokens (~1.06B) across `14` sessions and `205` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 275 | 40,078 | 39,322 |
| Rust | 54 | 24,386 | 24,084 |
| Python | 10 | 3,089 | 2,746 |
| SQL | 1 | 799 | 799 |
| Shell | 10 | 642 | 628 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 46 | 9,240 | 8,994 |
| Markdown Docs | 28 | 3,185 | 2,549 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **352** | **69,258** | **67,840** |
| **All Tracked Text** | **483** | **82,048** | **79,748** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 133 | +127,363 | -45,315 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 70 | +16,566 | -8,403 | 6 | 106 | 486.0M (485,961,153) |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 4 | 73 | 470.7M (470,686,249) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 18 | +11,664 | -443 | 4 | 26 | 106.5M (106,488,598) |

> **Terminology:** A **session** is one chat thread opened with a coding agent in this project; a **turn** is one prompt-and-response cycle within a session. Lines added/removed exclude lockfiles and generated files.

## Methodology & Ongoing Tracking

1. **Git trailer attribution:** Commits, lines added, and lines removed per model are computed directly from `git log HEAD` using `Co-Authored-By` trailers defined in `AGENTS.md`:

   ```text
   Co-Authored-By: <Agent Name> (<model-id>) <noreply@provider-domain>
   ```

2. **Usage metadata (`docs/build-stats-baseline.json`):** Stores repository/contributor links and optional non-git usage telemetry (sessions, turns, and recorded token counts) keyed by model ID. Running `sh syscraft stats --write` automatically mounts local coding-agent logs read-only (Antigravity, OpenAI Codex, Claude Code) and updates aggregate totals monotonically without recording host paths or session IDs. Models with zero commits are omitted.
3. **Refreshing this report:** Run inside the development container:

   ```sh
   sh syscraft stats --write
   ```

   Use `sh syscraft stats --check` to verify that `README.md`, `docs/build-stats.md`, and `apps/console/src/lib/build-stats.generated.json` are up to date.
