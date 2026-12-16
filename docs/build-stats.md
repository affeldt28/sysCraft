# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `192` (`+158,736` / `-48,053` lines across attributed history, excl. lockfiles)
- **Source code:** `95,819` lines (`92,939` non-blank across `451` files)
- **Production vs. test files:** `77,939` production lines (`354` files) · `17,880` test/verification lines (`97` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `110,666` lines (`589` files)
- **Recorded token volume:** `1,202,741,408` tokens (~1.20B) across `16` sessions and `215` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 368 | 60,606 | 58,665 |
| Rust | 58 | 29,797 | 29,257 |
| Python | 10 | 3,125 | 2,779 |
| SQL | 1 | 995 | 995 |
| Shell | 12 | 1,032 | 982 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 10,918 | 10,661 |
| Markdown Docs | 32 | 3,564 | 2,832 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **451** | **95,819** | **92,939** |
| **All Tracked Text** | **589** | **110,666** | **106,797** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 192 | +158,736 | -48,053 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 80 | +19,120 | -9,104 | 6 | 106 | 584.8M (584,802,083) |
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
