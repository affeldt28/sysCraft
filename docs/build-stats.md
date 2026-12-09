# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `121` (`+122,727` / `-44,921` lines across attributed history, excl. lockfiles)
- **Source code:** `66,900` lines (`65,670` non-blank across `345` files)
- **Production vs. test files:** `54,582` production lines (`275` files) · `12,318` test/verification lines (`70` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `79,455` lines (`472` files)
- **Recorded token volume:** `1,078,555,056` tokens (~1.08B) across `39` sessions and `1,403` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 270 | 39,403 | 38,664 |
| Rust | 54 | 24,101 | 23,812 |
| Python | 8 | 1,717 | 1,532 |
| SQL | 1 | 799 | 799 |
| Shell | 10 | 616 | 602 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 42 | 9,038 | 8,823 |
| Markdown Docs | 28 | 3,152 | 2,518 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **345** | **66,900** | **65,670** |
| **All Tracked Text** | **472** | **79,455** | **77,376** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 121 | +124,376 | -44,921 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 43 | +97,340 | -36,469 | 4 | 73 | 470.7M (470,686,249) |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 67 | +16,002 | -8,281 | 6 | 106 | 486.0M (485,961,153) |
| **Codex Auto Review** (`codex-auto-review`) | OpenAI Codex | 0 | +0 | -0 | 28 | 1,223 | 120.9M (120,926,625) |
| **Qwen 3.8 27B** (`qwen3.8:27b`) | GitHub Copilot | 0 | +0 | -0 | 1 | 1 | 981.0K (981,029) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 10 | +9,385 | -171 | — | — | — |

> **Terminology:** A **session** is one chat thread opened with a coding agent in this project; a **turn** is one prompt-and-response cycle (or automated review pass) within a session. Lines added/removed exclude lockfiles and generated files.

## Methodology & Ongoing Tracking

1. **Historical baseline (`docs/build-stats-baseline.json`):** The first 111 commits did not contain git trailers; their model attribution, line diffs, and token counts were recovered from local OpenAI Codex and GitHub Copilot session logs and correlated against git history.
2. **Ongoing attribution (git trailers):** Every commit after the baseline is attributed automatically (including commits, lines added, and lines removed) from `Co-Authored-By` trailers defined in `AGENTS.md`:

   ```text
   Co-Authored-By: <Agent Name> (<model-id>) <noreply@provider-domain>
   ```

3. **Refreshing this report:** Run inside the development container:

   ```sh
   sh syscraft stats --write
   ```

   Use `sh syscraft stats --check` to verify that `README.md`, `docs/build-stats.md`, and `apps/console/src/lib/build-stats.generated.json` are up to date.
