# Build Statistics & Model Attribution

Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.

- **Commits:** `255` (`+186,014` / `-59,333` lines across attributed history, excl. lockfiles)
- **Source code:** `105,908` lines (`102,536` non-blank across `483` files)
- **Production vs. test files:** `85,738` production lines (`376` files) · `20,170` test/verification lines (`107` files, plus inline Rust `#[cfg(test)]` modules)
- **All tracked text (excl. lockfiles & binaries):** `126,681` lines (`635` files)
- **Recorded token volume:** `1,305,831,116` tokens (~1.31B) across `20` sessions and `242` turns

## Lines of Code by Language

Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.

| Category | Files | Total Lines | Non-Blank Lines |
| --- | ---: | ---: | ---: |
| TypeScript / TSX | 399 | 69,752 | 67,361 |
| Rust | 59 | 30,658 | 30,077 |
| Python | 10 | 3,161 | 2,814 |
| SQL | 1 | 1,040 | 1,040 |
| Shell | 12 | 1,033 | 983 |
| CSS | 2 | 264 | 261 |
| Config & Infra | 57 | 16,069 | 15,726 |
| Markdown Docs | 38 | 4,339 | 3,454 |
| SVG Brand Assets | 57 | 365 | 365 |
| **Source Code Total** | **483** | **105,908** | **102,536** |
| **All Tracked Text** | **635** | **126,681** | **122,081** |

## Contributors

| Contributor | Commits | Lines Added | Lines Removed |
| --- | ---: | ---: | ---: |
| [affeldt28](https://github.com/affeldt28) | 255 | +186,014 | -59,333 |

## Models Used

| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Gemini 4 Neon** (`gemini-4-neon`) | Antigravity | 124 | +66,328 | -13,627 | 9 | 55 | 219.4M (219,419,790) |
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
