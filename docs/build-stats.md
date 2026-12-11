# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `186` (`+157,693` / `-47,855` lines across attributed history, excl. lockfiles)
- **Source code:** `95,001` lines (`92,155` non-blank across `449` files)
- **Production vs. test files:** `77,264` production lines (`353` files) · `17,737` test/verification lines (`96` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `109,838` lines (`587` files)
- **Recorded token volume:** `1,151,646,287` tokens (~1.15B) across `16` sessions and `215` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 366 | 59,840 | 57,928 |
| Rust | 58 | 29,745 | 29,210 |
| Python | 10 | 3,125 | 2,779 |
| SQL | 1 | 995 | 995 |
| Shell | 12 | 1,032 | 982 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 10,918 | 10,661 |
| Markdown Docs | 32 | 3,554 | 2,823 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **449** | **95,001** | **92,155** |
| **All Tracked Text** | **587** | **109,838** | **106,004** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 186 | +157,693 | -47,855 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 74 | +18,077 | -8,906 | 6 | 106 | 533.7M (533,706,962) |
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
