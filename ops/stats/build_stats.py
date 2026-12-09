"""Generate reproducible SysCraft lines-of-code, contributor, and AI model build stats inside a container."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASELINE_PATH = ROOT / "docs" / "build-stats-baseline.json"
REPORT_PATH = ROOT / "docs" / "build-stats.md"
README_PATH = ROOT / "README.md"
CONSOLE_JSON_PATH = ROOT / "apps" / "console" / "src" / "lib" / "build-stats.generated.json"

BEGIN_MARKER = "<!-- BEGIN:build-stats -->"
END_MARKER = "<!-- END:build-stats -->"

EXCLUDED_DIRS = {
    ".git",
    ".sysCraft",
    ".turbo",
    ".tanstack",
    "node_modules",
    "target",
    "dist",
    "__pycache__",
    "test-results",
    "playwright-report",
}

EXCLUDED_FILENAMES = {
    "Cargo.lock",
    "bun.lock",
    "package-lock.json",
    "routeTree.gen.ts",
    "build-stats.generated.json",
}

BINARY_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".ico",
    ".woff",
    ".woff2",
    ".ttf",
    ".otf",
    ".pdf",
    ".zip",
    ".tar",
    ".gz",
    ".db",
    ".sqlite",
}

SOURCE_CATEGORIES = {
    "TypeScript / TSX",
    "Rust",
    "Python",
    "SQL",
    "Shell",
    "CSS",
}

LANGUAGE_ORDER = [
    "TypeScript / TSX",
    "Rust",
    "Python",
    "SQL",
    "Shell",
    "CSS",
    "Config & Infra",
    "Markdown Docs",
    "SVG Brand Assets",
]

TEST_PATH_RE = re.compile(
    r"(^|/)(tests?|__tests__|e2e)/|\.(test|spec)\.(ts|tsx|js|mjs|rs|py)$|^ops/testing/"
)

MODEL_DISPLAY_NAMES = {
    "gpt-6.1-sol": "GPT-6.1-Sol",
    "gpt-6.2-sol": "GPT-6.2-Sol",
    "codex-auto-review": "Codex Auto Review",
    "qwen3.8:27b": "Qwen 3.8 27B",
    "gemini-4-neon": "Gemini 4 Neon",
}

TRAILER_RE = re.compile(r"^(AI-Model|AI-Agent|Co-Authored-By)\s*:\s*(.+)$", re.IGNORECASE)
CO_AUTHOR_MODEL_RE = re.compile(r"^(.+?)\s*\(([^()]+)\)\s*$")
NUMSTAT_RE = re.compile(r"^(\d+)\t(\d+)\t(.+)$")


@dataclass
class CategoryStats:
    files: int = 0
    total_lines: int = 0
    non_blank_lines: int = 0


@dataclass
class ContributorRecord:
    name: str
    commits: int = 0
    lines_added: int = 0
    lines_removed: int = 0
    profile_url: str | None = None


@dataclass
class ModelRecord:
    model_id: str
    name: str
    agent: str
    commits: int = 0
    lines_added: int = 0
    lines_removed: int = 0
    sessions: int | None = None
    turns: int | None = None
    tokens: int | None = None


@dataclass
class RepoStats:
    repository_url: str = "https://github.com/affeldt28/syscraft"
    by_category: dict[str, CategoryStats] = field(default_factory=dict)
    prod_code: CategoryStats = field(default_factory=CategoryStats)
    test_code: CategoryStats = field(default_factory=CategoryStats)
    source_total: CategoryStats = field(default_factory=CategoryStats)
    all_text_total: CategoryStats = field(default_factory=CategoryStats)
    total_commits: int = 0
    first_commit_date: str = ""
    last_commit_date: str = ""
    unattributed_post_baseline_commits: int = 0
    unattributed_post_baseline_added: int = 0
    unattributed_post_baseline_removed: int = 0
    contributors: list[ContributorRecord] = field(default_factory=list)
    models: list[ModelRecord] = field(default_factory=list)
    git_available: bool = False


def ensure_container() -> None:
    if not Path("/.dockerenv").is_file() and os.environ.get("SYSCRAFT_CONTAINER") != "1":
        raise RuntimeError("Run build stats inside the SysCraft development container (sh syscraft stats).")


def run_git(args: list[str]) -> str | None:
    if not (ROOT / ".git").exists():
        return None
    proc = subprocess.run(
        ["git", "-c", f"safe.directory={ROOT}", *args],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return None
    return proc.stdout


def list_repo_files() -> list[str]:
    git_out = run_git(["ls-files", "--cached", "--others", "--exclude-standard"])
    if git_out is not None:
        return [line.strip() for line in git_out.splitlines() if line.strip()]

    files: list[str] = []
    for current, dirs, names in os.walk(ROOT):
        dirs[:] = sorted(
            d for d in dirs if d not in EXCLUDED_DIRS and (not d.startswith(".") or d in {".github", ".vscode"})
        )
        for name in sorted(names):
            rel = (Path(current) / name).relative_to(ROOT).as_posix()
            files.append(rel)
    return files


def is_excluded_stat_path(rel: str) -> bool:
    cleaned = rel.split(" => ")[-1].rstrip("}")
    path = Path(cleaned)
    return path.name in EXCLUDED_FILENAMES or path.suffix.lower() in BINARY_EXTENSIONS


def classify_file(rel: str) -> str | None:
    path = Path(rel)
    name = path.name
    suffix = path.suffix.lower()

    if name in EXCLUDED_FILENAMES or suffix in BINARY_EXTENSIONS:
        return None
    if name.startswith(".env") and name != ".env.example":
        return None
    if any(part in EXCLUDED_DIRS for part in path.parts):
        return None

    if suffix in {".ts", ".tsx", ".mjs", ".js", ".jsx"}:
        return "TypeScript / TSX"
    if suffix == ".rs":
        return "Rust"
    if suffix == ".py":
        return "Python"
    if suffix == ".sql":
        return "SQL"
    if suffix == ".sh" or rel == "syscraft":
        return "Shell"
    if suffix == ".css":
        return "CSS"
    if suffix == ".md":
        return "Markdown Docs"
    if suffix == ".svg":
        return "SVG Brand Assets"
    return "Config & Infra"


def count_lines(path: Path) -> tuple[int, int] | None:
    if not path.is_file() or path.is_symlink():
        return None
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in raw:
        return None
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return None

    lines = text.splitlines()
    non_blank = sum(1 for line in lines if line.strip())
    return len(lines), non_blank


def parse_post_baseline_commits(log_out: str) -> list[tuple[list[str], str, int, int]]:
    results: list[tuple[list[str], str, int, int]] = []
    for raw_commit in log_out.split("\x1e"):
        if not raw_commit.strip():
            continue
        parts = raw_commit.split("\x1f", 2)
        if len(parts) < 3:
            continue
        _, body, numstat_block = parts

        commit_models: list[str] = []
        commit_agent = ""
        co_author_models: list[tuple[str, str]] = []
        for line in body.splitlines():
            match = TRAILER_RE.match(line.strip())
            if not match:
                continue
            key_name, value = match.group(1).lower(), match.group(2).strip()
            if key_name == "co-authored-by" and value:
                co = value.split("<", 1)[0].strip()
                parsed = CO_AUTHOR_MODEL_RE.match(co)
                if parsed:
                    co_author_models.append((parsed.group(1).strip(), parsed.group(2).strip()))
            elif key_name == "ai-model" and value:
                commit_models.append(value)
            elif key_name == "ai-agent" and value and not commit_agent:
                commit_agent = value

        if co_author_models:
            commit_models = []
            for co_agent, co_model in co_author_models:
                commit_models.append(co_model)
                if co_agent and not commit_agent:
                    commit_agent = co_agent

        added = 0
        removed = 0
        for line in numstat_block.splitlines():
            m = NUMSTAT_RE.match(line.strip())
            if not m:
                continue
            a, d, rel = int(m.group(1)), int(m.group(2)), m.group(3)
            if is_excluded_stat_path(rel):
                continue
            added += a
            removed += d

        results.append((commit_models, commit_agent, added, removed))
    return results


def parse_contributors(log_out: str, profiles: dict[str, str]) -> list[ContributorRecord]:
    by_name: dict[str, ContributorRecord] = {}
    for raw_commit in log_out.split("\x1e"):
        if not raw_commit.strip():
            continue
        parts = raw_commit.split("\x1f", 1)
        if len(parts) < 2:
            continue
        author = parts[0].strip()
        numstat_block = parts[1]
        if not author:
            continue
        rec = by_name.get(author)
        if rec is None:
            rec = ContributorRecord(
                name=author,
                profile_url=profiles.get(author),
            )
            by_name[author] = rec
        rec.commits += 1
        for line in numstat_block.splitlines():
            m = NUMSTAT_RE.match(line.strip())
            if not m:
                continue
            a, d, rel = int(m.group(1)), int(m.group(2)), m.group(3)
            if is_excluded_stat_path(rel):
                continue
            rec.lines_added += a
            rec.lines_removed += d

    return sorted(by_name.values(), key=lambda c: (-c.commits, -c.lines_added, c.name.lower()))


def load_models_and_git(stats: RepoStats) -> None:
    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    if baseline.get("repositoryUrl"):
        stats.repository_url = str(baseline["repositoryUrl"])
    profiles = {str(k): str(v) for k, v in (baseline.get("contributorProfiles") or {}).items()}
    baseline_commit = baseline.get("baselineCommit", "")
    baseline_range = baseline.get("baselineRange", {})
    stats.total_commits = int(baseline_range.get("totalCommits", 0))
    stats.first_commit_date = str(baseline_range.get("startDate", ""))
    stats.last_commit_date = str(baseline_range.get("endDate", ""))

    models_by_key: dict[str, ModelRecord] = {}
    ordered_keys: list[str] = []

    for entry in baseline.get("models", []):
        key = entry["id"].strip().lower()
        rec = ModelRecord(
            model_id=entry["id"],
            name=entry["name"],
            agent=entry["agent"],
            commits=int(entry.get("commits", 0)),
            lines_added=int(entry.get("linesAdded", 0)),
            lines_removed=int(entry.get("linesRemoved", 0)),
            sessions=entry.get("sessions"),
            turns=entry.get("turns"),
            tokens=entry.get("tokens"),
        )
        models_by_key[key] = rec
        ordered_keys.append(key)

    head_count = run_git(["rev-list", "--count", "HEAD"])
    if head_count is not None:
        stats.git_available = True
        stats.total_commits = int(head_count.strip())
        dates_out = run_git(["log", "--format=%cs"])
        if dates_out:
            commit_dates = [line.strip() for line in dates_out.splitlines() if line.strip()]
            if commit_dates:
                stats.last_commit_date = commit_dates[0]
                stats.first_commit_date = commit_dates[-1]

        contrib_out = run_git(["log", "--numstat", "--format=%x1e%an%x1f"])
        if contrib_out:
            stats.contributors = parse_contributors(contrib_out, profiles)

        if baseline_commit and run_git(["cat-file", "-e", f"{baseline_commit}^{{commit}}"]) is not None:
            log_out = run_git(["log", f"{baseline_commit}..HEAD", "--numstat", "--format=%x1e%H%x1f%B%x1f"])
            if log_out:
                for commit_models, commit_agent, added, removed in parse_post_baseline_commits(log_out):
                    if not commit_models:
                        stats.unattributed_post_baseline_commits += 1
                        stats.unattributed_post_baseline_added += added
                        stats.unattributed_post_baseline_removed += removed
                        continue

                    seen_in_commit: set[str] = set()
                    for idx, model_val in enumerate(commit_models):
                        norm = model_val.strip().lower()
                        if norm in seen_in_commit:
                            continue
                        seen_in_commit.add(norm)
                        if norm not in models_by_key:
                            display_name = MODEL_DISPLAY_NAMES.get(norm, model_val.strip())
                            models_by_key[norm] = ModelRecord(
                                model_id=model_val.strip(),
                                name=display_name,
                                agent=commit_agent or "Coding Agent",
                                commits=0,
                                lines_added=0,
                                lines_removed=0,
                            )
                            ordered_keys.append(norm)
                        rec = models_by_key[norm]
                        rec.commits += 1
                        if idx == 0:
                            rec.lines_added += added
                            rec.lines_removed += removed

    stats.models = [models_by_key[k] for k in ordered_keys]


def collect_stats() -> RepoStats:
    stats = RepoStats()
    by_cat: dict[str, CategoryStats] = defaultdict(CategoryStats)

    for rel in list_repo_files():
        category = classify_file(rel)
        if category is None:
            continue
        counts = count_lines(ROOT / rel)
        if counts is None:
            continue
        total_lines, non_blank = counts

        cat = by_cat[category]
        cat.files += 1
        cat.total_lines += total_lines
        cat.non_blank_lines += non_blank

        stats.all_text_total.files += 1
        stats.all_text_total.total_lines += total_lines
        stats.all_text_total.non_blank_lines += non_blank

        if category in SOURCE_CATEGORIES:
            stats.source_total.files += 1
            stats.source_total.total_lines += total_lines
            stats.source_total.non_blank_lines += non_blank

            bucket = stats.test_code if TEST_PATH_RE.search(rel) else stats.prod_code
            bucket.files += 1
            bucket.total_lines += total_lines
            bucket.non_blank_lines += non_blank

    stats.by_category = dict(by_cat)
    load_models_and_git(stats)
    return stats


def format_tokens(tokens: int | None) -> str:
    if tokens is None:
        return "—"
    if tokens >= 1_000_000_000:
        return f"{tokens / 1_000_000_000:.2f}B"
    if tokens >= 1_000_000:
        return f"{tokens / 1_000_000:.1f}M"
    if tokens >= 1_000:
        return f"{tokens / 1_000:.1f}K"
    return str(tokens)


def render_console_json(stats: RepoStats) -> str:
    total_tokens = sum(m.tokens for m in stats.models if m.tokens is not None)
    total_sessions = sum(m.sessions for m in stats.models if m.sessions is not None)
    total_turns = sum(m.turns for m in stats.models if m.turns is not None)
    total_added = sum(m.lines_added for m in stats.models) + stats.unattributed_post_baseline_added
    total_removed = sum(m.lines_removed for m in stats.models) + stats.unattributed_post_baseline_removed

    languages = []
    for category in LANGUAGE_ORDER:
        cat = stats.by_category.get(category)
        if not cat or cat.files == 0:
            continue
        languages.append(
            {
                "category": category,
                "files": cat.files,
                "totalLines": cat.total_lines,
                "nonBlankLines": cat.non_blank_lines,
                "isSource": category in SOURCE_CATEGORIES,
            }
        )

    contributors = [
        {
            "name": c.name,
            "commits": c.commits,
            "linesAdded": c.lines_added,
            "linesRemoved": c.lines_removed,
            "profileUrl": c.profile_url,
        }
        for c in stats.contributors
    ]

    models = [
        {
            "id": m.model_id,
            "name": m.name,
            "agent": m.agent,
            "commits": m.commits,
            "linesAdded": m.lines_added,
            "linesRemoved": m.lines_removed,
            "sessions": m.sessions,
            "turns": m.turns,
            "tokens": m.tokens,
        }
        for m in stats.models
    ]

    if stats.unattributed_post_baseline_commits:
        models.append(
            {
                "id": "direct",
                "name": "Unspecified / Human",
                "agent": "Direct commit",
                "commits": stats.unattributed_post_baseline_commits,
                "linesAdded": stats.unattributed_post_baseline_added,
                "linesRemoved": stats.unattributed_post_baseline_removed,
                "sessions": None,
                "turns": None,
                "tokens": None,
            }
        )

    payload = {
        "repositoryUrl": stats.repository_url,
        "totalCommits": stats.total_commits,
        "totalLinesAdded": total_added,
        "totalLinesRemoved": total_removed,
        "totalTokens": total_tokens,
        "totalSessions": total_sessions,
        "totalTurns": total_turns,
        "sourceCode": {
            "files": stats.source_total.files,
            "totalLines": stats.source_total.total_lines,
            "nonBlankLines": stats.source_total.non_blank_lines,
        },
        "productionCode": {
            "files": stats.prod_code.files,
            "totalLines": stats.prod_code.total_lines,
            "nonBlankLines": stats.prod_code.non_blank_lines,
        },
        "testCode": {
            "files": stats.test_code.files,
            "totalLines": stats.test_code.total_lines,
            "nonBlankLines": stats.test_code.non_blank_lines,
        },
        "allTrackedText": {
            "files": stats.all_text_total.files,
            "totalLines": stats.all_text_total.total_lines,
            "nonBlankLines": stats.all_text_total.non_blank_lines,
        },
        "languages": languages,
        "contributors": contributors,
        "models": models,
    }
    return json.dumps(payload, indent="\t", ensure_ascii=False) + "\n"


def render_readme_snippet(stats: RepoStats) -> str:
    total_tokens = sum(m.tokens for m in stats.models if m.tokens is not None)
    ts_lines = stats.by_category.get("TypeScript / TSX", CategoryStats()).total_lines
    rs_lines = stats.by_category.get("Rust", CategoryStats()).total_lines

    lines = [
        BEGIN_MARKER,
        f"SysCraft currently comprises **{stats.source_total.total_lines:,} lines of source code** "
        f"({stats.prod_code.total_lines:,} production + {stats.test_code.total_lines:,} test/verification lines across "
        f"{stats.source_total.files:,} source files; {stats.all_text_total.total_lines:,} tracked text lines including docs and config) "
        f"over **{stats.total_commits:,} commits** (~{format_tokens(total_tokens)} recorded tokens).",
        "",
        f"- **Languages:** {ts_lines:,} TypeScript/TSX · {rs_lines:,} Rust · "
        f"{stats.source_total.total_lines - ts_lines - rs_lines:,} Python/SQL/Shell/CSS",
        "",
        "| Model | Agent | Commits | Lines Added | Lines Removed | Tokens |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
    ]

    for m in stats.models:
        lines.append(
            f"| **{m.name}** (`{m.model_id}`) | {m.agent} | {m.commits:,} | "
            f"+{m.lines_added:,} | -{m.lines_removed:,} | {format_tokens(m.tokens)} |"
        )

    if stats.unattributed_post_baseline_commits:
        lines.append(
            f"| Unspecified / Human | Direct commit | {stats.unattributed_post_baseline_commits:,} | "
            f"+{stats.unattributed_post_baseline_added:,} | -{stats.unattributed_post_baseline_removed:,} | — |"
        )

    lines.extend(
        [
            "",
            "See [build statistics and model attribution](docs/build-stats.md) for contributors, the full language breakdown, "
            "and how to refresh these metrics with `sh syscraft stats --write`.",
            END_MARKER,
        ]
    )
    return "\n".join(lines)


def render_report(stats: RepoStats) -> str:
    total_tokens = sum(m.tokens for m in stats.models if m.tokens is not None)
    total_sessions = sum(m.sessions for m in stats.models if m.sessions is not None)
    total_turns = sum(m.turns for m in stats.models if m.turns is not None)
    total_added = sum(m.lines_added for m in stats.models) + stats.unattributed_post_baseline_added
    total_removed = sum(m.lines_removed for m in stats.models) + stats.unattributed_post_baseline_removed

    lines = [
        "# Build Statistics & Model Attribution",
        "",
        "Reproducible lines-of-code, contributor, and AI model usage report for **SysCraft**.",
        "",
        f"- **Commits:** `{stats.total_commits:,}` (`+{total_added:,}` / `-{total_removed:,}` lines across attributed history, excl. lockfiles)",
        f"- **Source code:** `{stats.source_total.total_lines:,}` lines (`{stats.source_total.non_blank_lines:,}` non-blank across `{stats.source_total.files:,}` files)",
        f"- **Production vs. test files:** `{stats.prod_code.total_lines:,}` production lines (`{stats.prod_code.files:,}` files) · "
        f"`{stats.test_code.total_lines:,}` test/verification lines (`{stats.test_code.files:,}` files, plus inline Rust `#[cfg(test)]` modules)",
        f"- **All tracked text (excl. lockfiles & binaries):** `{stats.all_text_total.total_lines:,}` lines (`{stats.all_text_total.files:,}` files)",
        f"- **Recorded token volume:** `{total_tokens:,}` tokens (~{format_tokens(total_tokens)}) across `{total_sessions}` sessions and `{total_turns:,}` turns",
        "",
        "## Lines of Code by Language",
        "",
        "Lockfiles (`Cargo.lock`, `bun.lock`), generated files (`routeTree.gen.ts`, `build-stats.generated.json`), and binary assets (images, fonts) are excluded.",
        "",
        "| Category | Files | Total Lines | Non-Blank Lines |",
        "| --- | ---: | ---: | ---: |",
    ]

    for category in LANGUAGE_ORDER:
        cat = stats.by_category.get(category)
        if not cat or cat.files == 0:
            continue
        lines.append(f"| {category} | {cat.files:,} | {cat.total_lines:,} | {cat.non_blank_lines:,} |")

    lines.extend(
        [
            f"| **Source Code Total** | **{stats.source_total.files:,}** | **{stats.source_total.total_lines:,}** | **{stats.source_total.non_blank_lines:,}** |",
            f"| **All Tracked Text** | **{stats.all_text_total.files:,}** | **{stats.all_text_total.total_lines:,}** | **{stats.all_text_total.non_blank_lines:,}** |",
            "",
        ]
    )

    if stats.contributors:
        lines.extend(
            [
                "## Contributors",
                "",
                "| Contributor | Commits | Lines Added | Lines Removed |",
                "| --- | ---: | ---: | ---: |",
            ]
        )
        for c in stats.contributors:
            label = f"[{c.name}]({c.profile_url})" if c.profile_url else c.name
            lines.append(f"| {label} | {c.commits:,} | +{c.lines_added:,} | -{c.lines_removed:,} |")
        lines.append("")

    lines.extend(
        [
            "## Models Used",
            "",
            "| Model | Agent | Commits | Lines Added | Lines Removed | Sessions | Turns | Recorded Tokens |",
            "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )

    for m in stats.models:
        sessions_str = f"{m.sessions:,}" if m.sessions is not None else "—"
        turns_str = f"{m.turns:,}" if m.turns is not None else "—"
        tokens_str = f"{format_tokens(m.tokens)} ({m.tokens:,})" if m.tokens is not None else "—"
        lines.append(
            f"| **{m.name}** (`{m.model_id}`) | {m.agent} | {m.commits:,} | "
            f"+{m.lines_added:,} | -{m.lines_removed:,} | {sessions_str} | {turns_str} | {tokens_str} |"
        )

    if stats.unattributed_post_baseline_commits:
        lines.append(
            f"| Unspecified / Human | Direct commit | {stats.unattributed_post_baseline_commits:,} | "
            f"+{stats.unattributed_post_baseline_added:,} | -{stats.unattributed_post_baseline_removed:,} | — | — | — |"
        )

    lines.extend(
        [
            "",
            "> **Terminology:** A **session** is one chat thread opened with a coding agent in this project; a **turn** is one prompt-and-response cycle (or automated review pass) within a session. Lines added/removed exclude lockfiles and generated files.",
            "",
            "## Methodology & Ongoing Tracking",
            "",
            "1. **Historical baseline (`docs/build-stats-baseline.json`):** The first 111 commits did not contain git trailers; their model attribution, line diffs, and token counts were recovered from local OpenAI Codex and GitHub Copilot session logs and correlated against git history.",
            "2. **Ongoing attribution (git trailers):** Every commit after the baseline is attributed automatically (including commits, lines added, and lines removed) from `Co-Authored-By` trailers defined in `AGENTS.md`:",
            "",
            "   ```text",
            "   Co-Authored-By: <Agent Name> (<model-id>) <noreply@provider-domain>",
            "   ```",
            "",
            "3. **Refreshing this report:** Run inside the development container:",
            "",
            "   ```sh",
            "   sh syscraft stats --write",
            "   ```",
            "",
            "   Use `sh syscraft stats --check` to verify that `README.md`, `docs/build-stats.md`, and `apps/console/src/lib/build-stats.generated.json` are up to date.",
            "",
        ]
    )
    return "\n".join(lines)


def splice_readme(existing: str, snippet: str) -> str:
    if BEGIN_MARKER in existing and END_MARKER in existing:
        start = existing.index(BEGIN_MARKER)
        end = existing.index(END_MARKER) + len(END_MARKER)
        return existing[:start] + snippet + existing[end:]
    raise RuntimeError(f"Markers {BEGIN_MARKER} / {END_MARKER} not found in README.md")


def main(argv: list[str]) -> int:
    ensure_container()
    parser = argparse.ArgumentParser(description="Compute SysCraft LOC, contributor, and AI model attribution stats.")
    parser.add_argument("--write", action="store_true", help="Update docs/build-stats.md, README.md, and console stats JSON in place.")
    parser.add_argument("--check", action="store_true", help="Exit non-zero if generated build stats files are stale.")
    args = parser.parse_args(argv)

    stats = collect_stats()
    report = render_report(stats)
    snippet = render_readme_snippet(stats)
    console_json = render_console_json(stats)

    if args.write:
        REPORT_PATH.write_text(report, encoding="utf-8")
        CONSOLE_JSON_PATH.write_text(console_json, encoding="utf-8")
        updated_readme = splice_readme(README_PATH.read_text(encoding="utf-8"), snippet)
        README_PATH.write_text(updated_readme, encoding="utf-8")
        print(
            f"Updated {REPORT_PATH.relative_to(ROOT)}, {CONSOLE_JSON_PATH.relative_to(ROOT)}, "
            f"and {README_PATH.relative_to(ROOT)} ({stats.source_total.total_lines:,} source lines, {stats.total_commits:,} commits)."
        )
        return 0

    if args.check:
        stale: list[str] = []
        if not REPORT_PATH.is_file() or REPORT_PATH.read_text(encoding="utf-8") != report:
            stale.append(str(REPORT_PATH.relative_to(ROOT)))
        if not CONSOLE_JSON_PATH.is_file() or CONSOLE_JSON_PATH.read_text(encoding="utf-8") != console_json:
            stale.append(str(CONSOLE_JSON_PATH.relative_to(ROOT)))
        current_readme = README_PATH.read_text(encoding="utf-8")
        if splice_readme(current_readme, snippet) != current_readme:
            stale.append(str(README_PATH.relative_to(ROOT)))
        if stale:
            print(f"Build stats are stale: {', '.join(stale)}. Run: sh syscraft stats --write", file=sys.stderr)
            return 1
        print(f"Build stats are up to date ({stats.source_total.total_lines:,} source lines, {stats.total_commits:,} commits).")
        return 0

    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
