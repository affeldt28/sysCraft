# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `124` (`+124,908` / `-45,128` lines across attributed history, excl. lockfiles)
- **Source code:** `67,246` lines (`65,977` non-blank across `345` files)
- **Production vs. test files:** `54,927` production lines (`275` files) · `12,319` test/verification lines (`70` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `79,780` lines (`472` files)
- **Recorded token volume:** `1,054,780,457` tokens (~1.05B) across `14` sessions and `202` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 270 | 39,405 | 38,666 |
| Rust | 54 | 24,101 | 23,812 |
| Python | 8 | 2,035 | 1,811 |
| SQL | 1 | 799 | 799 |
| Shell | 10 | 642 | 628 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 42 | 9,012 | 8,797 |
| Markdown Docs | 28 | 3,157 | 2,523 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **345** | **67,246** | **65,977** |
| **All Tracked Text** | **472** | **79,780** | **77,662** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 124 | +124,908 | -45,128 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 65 | +15,966 | -8,280 | 6 | 106 | 486.0M (485,961,153) |
| **GPT-6.1-Sol** (`gpt-6.1-sol`) | OpenAI Codex | 41 | +96,899 | -36,429 | 4 | 73 | 470.7M (470,686,249) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 15 | +9,953 | -379 | 4 | 23 | 98.1M (98,133,055) |
| Unspecified / Human | Direct commit | 3 | +2,090 | -40 | — | — | — |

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
