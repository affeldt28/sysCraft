# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `168` (`+150,832` / `-46,312` lines across attributed history, excl. lockfiles)
- **Source code:** `89,881` lines (`87,251` non-blank across `430` files)
- **Production vs. test files:** `73,375` production lines (`337` files) · `16,506` test/verification lines (`93` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `104,520` lines (`568` files)
- **Recorded token volume:** `1,091,778,584` tokens (~1.09B) across `15` sessions and `207` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 347 | 55,274 | 53,563 |
| Rust | 58 | 29,220 | 28,700 |
| Python | 10 | 3,125 | 2,779 |
| SQL | 1 | 966 | 966 |
| Shell | 12 | 1,032 | 982 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 49 | 10,734 | 10,477 |
| Markdown Docs | 32 | 3,540 | 2,811 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **430** | **89,881** | **87,251** |
| **All Tracked Text** | **568** | **104,520** | **100,904** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 168 | +150,832 | -46,312 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **GPT-6.2-Sol** (`gpt-6.2-sol`) | OpenAI Codex | 71 | +16,594 | -8,427 | 6 | 106 | 492.0M (491,999,730) |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 52 | +35,105 | -1,416 | 5 | 28 | 129.1M (129,092,605) |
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
