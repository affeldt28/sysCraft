# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `208` (`+165,910` / `-49,226` lines across attributed history, excl. lockfiles)
- **Source code:** `101,503` lines (`98,353` non-blank across `463` files)
- **Production vs. test files:** `82,846` production lines (`364` files) · `18,657` test/verification lines (`99` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `116,694` lines (`601` files)
- **Recorded token volume:** `1,250,619,483` tokens (~1.25B) across `17` sessions and `226` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 379 | 65,690 | 63,501 |
| Rust | 59 | 30,316 | 29,755 |
| Python | 10 | 3,160 | 2,813 |
| SQL | 1 | 1,040 | 1,040 |
| Shell | 12 | 1,033 | 983 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 11,239 | 10,981 |
| Markdown Docs | 32 | 3,587 | 2,851 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **463** | **101,503** | **98,353** |
| **All Tracked Text** | **601** | **116,694** | **112,550** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 208 | +165,910 | -49,226 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 81 | +20,351 | -9,123 | 6 | 106 | 613.6M (613,598,070) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 80 | +46,284 | -3,591 | 6 | 41 | 164.7M (164,747,215) |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 4 | 73 | 470.7M (470,686,249) |
| **GPT 6.3 Astra** (`gpt-6.3-astra`) | OpenAI Codex | 1 | +133 | -19 | 1 | 6 | 1.6M (1,587,949) |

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
