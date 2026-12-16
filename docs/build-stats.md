# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `196` (`+160,252` / `-48,413` lines across attributed history, excl. lockfiles)
- **Source code:** `96,969` lines (`94,047` non-blank across `456` files)
- **Production vs. test files:** `79,079` production lines (`359` files) · `17,890` test/verification lines (`97` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `111,850` lines (`594` files)
- **Recorded token volume:** `1,236,660,006` tokens (~1.24B) across `16` sessions and `216` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 372 | 61,215 | 59,253 |
| Rust | 59 | 30,316 | 29,755 |
| Python | 10 | 3,146 | 2,800 |
| SQL | 1 | 995 | 995 |
| Shell | 12 | 1,033 | 983 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 10,931 | 10,673 |
| Markdown Docs | 32 | 3,585 | 2,849 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **456** | **96,969** | **94,047** |
| **All Tracked Text** | **594** | **111,850** | **107,934** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 196 | +160,252 | -48,413 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 81 | +20,351 | -9,123 | 6 | 106 | 613.6M (613,598,070) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 69 | +40,759 | -2,797 | 6 | 37 | 152.4M (152,375,687) |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 4 | 73 | 470.7M (470,686,249) |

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
