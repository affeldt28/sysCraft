# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `123` (`+124,505` / `-45,086` lines across attributed history, excl. lockfiles)
- **Source code:** `66,892` lines (`65,662` non-blank across `345` files)
- **Production vs. test files:** `54,573` production lines (`275` files) · `12,319` test/verification lines (`70` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `79,419` lines (`472` files)
- **Recorded token volume:** `956,647,402` tokens (~956.6M) across `10` sessions and `179` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 270 | 39,405 | 38,666 |
| Rust | 54 | 24,101 | 23,812 |
| Python | 8 | 1,707 | 1,522 |
| SQL | 1 | 799 | 799 |
| Shell | 10 | 616 | 602 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 42 | 9,012 | 8,797 |
| Markdown Docs | 28 | 3,150 | 2,516 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **345** | **66,892** | **65,662** |
| **All Tracked Text** | **472** | **79,419** | **77,340** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 123 | +124,505 | -45,086 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 65 | +15,966 | -8,280 | 6 | 106 | 486.0M (485,961,153) |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 4 | 73 | 470.7M (470,686,249) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 14 | +9,550 | -337 | — | — | — |
| Unspecified / Human | Direct commit | 3 | +2,090 | -40 | — | — | — |

> **Terminology:** A **session** is one chat thread opened with a coding agent in this project; a **turn** is one prompt-and-response cycle within a session. Lines added/removed exclude lockfiles and generated files.

## Methodology & Ongoing Tracking

1. **Git trailer attribution:** Commits, lines added, and lines removed per model are computed directly from `git log HEAD` using `Co-Authored-By` trailers defined in `AGENTS.md`:

   ```text
   Co-Authored-By: <Agent Name> (<model-id>) <noreply@provider-domain>
   ```

2. **Usage metadata (`docs/build-stats-baseline.json`):** Stores repository/contributor links and optional non-git usage telemetry (sessions, turns, and recorded token counts) keyed by model ID. Models with zero commits are omitted.
3. **Refreshing this report:** Run inside the development container:

   ```sh
   sh syscraft stats --write
   ```

   Use `sh syscraft stats --check` to verify that `README.md`, `docs/build-stats.md`, and `apps/console/src/lib/build-stats.generated.json` are up to date.
