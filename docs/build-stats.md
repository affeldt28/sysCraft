# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `211` (`+165,968` / `-49,292` lines across attributed history, excl. lockfiles)
- **Source code:** `101,485` lines (`98,336` non-blank across `463` files)
- **Production vs. test files:** `82,826` production lines (`364` files) · `18,659` test/verification lines (`99` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `116,676` lines (`601` files)
- **Recorded token volume:** `1,251,942,494` tokens (~1.25B) across `18` sessions and `229` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 379 | 65,672 | 63,484 |
| Rust | 59 | 30,316 | 29,755 |
| Python | 10 | 3,160 | 2,813 |
| SQL | 1 | 1,040 | 1,040 |
| Shell | 12 | 1,033 | 983 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 11,239 | 10,981 |
| Markdown Docs | 32 | 3,587 | 2,851 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **463** | **101,485** | **98,336** |
| **All Tracked Text** | **601** | **116,676** | **112,533** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 211 | +165,968 | -49,292 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 81 | +46,297 | -3,604 | 7 | 42 | 165.5M (165,531,168) |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 81 | +20,351 | -9,123 | 6 | 106 | 613.6M (613,598,070) |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 4 | 73 | 470.7M (470,686,249) |
| **GPT 6.3 Astra** (`gpt-6.3-astra`) | OpenAI Codex | 2 | +152 | -56 | 1 | 8 | 2.1M (2,127,007) |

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
