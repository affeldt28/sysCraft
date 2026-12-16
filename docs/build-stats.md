# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `194` (`+159,976` / `-48,096` lines across attributed history, excl. lockfiles)
- **Source code:** `97,010` lines (`94,091` non-blank across `455` files)
- **Production vs. test files:** `79,130` production lines (`358` files) · `17,880` test/verification lines (`97` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `111,890` lines (`593` files)
- **Recorded token volume:** `1,230,625,202` tokens (~1.23B) across `16` sessions and `215` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 371 | 61,278 | 59,319 |
| Rust | 59 | 30,316 | 29,755 |
| Python | 10 | 3,125 | 2,779 |
| SQL | 1 | 995 | 995 |
| Shell | 12 | 1,032 | 982 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 10,930 | 10,672 |
| Markdown Docs | 32 | 3,585 | 2,849 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **455** | **97,010** | **94,091** |
| **All Tracked Text** | **593** | **111,890** | **107,977** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 194 | +159,976 | -48,096 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 81 | +20,351 | -9,123 | 6 | 106 | 612.7M (612,685,877) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 67 | +40,483 | -2,480 | 6 | 36 | 147.3M (147,253,076) |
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
