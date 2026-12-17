# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `231` (`+175,739` / `-55,832` lines across attributed history, excl. lockfiles)
- **Source code:** `104,454` lines (`101,115` non-blank across `479` files)
- **Production vs. test files:** `84,459` production lines (`374` files) · `19,995` test/verification lines (`105` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `119,907` lines (`618` files)
- **Recorded token volume:** `1,277,886,006` tokens (~1.28B) across `19` sessions and `230` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 395 | 68,337 | 65,979 |
| Rust | 59 | 30,620 | 30,039 |
| Python | 10 | 3,160 | 2,813 |
| SQL | 1 | 1,040 | 1,040 |
| Shell | 12 | 1,033 | 983 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 11,236 | 10,978 |
| Markdown Docs | 33 | 3,852 | 3,085 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **479** | **104,454** | **101,115** |
| **All Tracked Text** | **618** | **119,907** | **115,543** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 231 | +175,739 | -55,832 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 100 | +56,053 | -10,126 | 8 | 43 | 191.5M (191,474,680) |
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
