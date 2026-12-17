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
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from generate_credits import generate_credits  # noqa: E402

BASELINE_PATH = ROOT / "docs" / "build-stats-baseline.json"
CREDITS_JSON_PATH = ROOT / "contributors" / "credits.json"
PEOPLE_TOML_PATH = ROOT / "contributors" / "people.toml"
REPORT_PATH = ROOT / "docs" / "build-stats.md"
README_PATH = ROOT / "README.md"
CONSOLE_JSON_PATH = ROOT / "apps" / "console" / "src" / "lib" / "build-stats.generated.json"
AGENT_LOGS_ROOT = Path(os.environ.get("SYSCRAFT_AGENT_LOGS_DIR", "/run/agent-logs"))

EFFORT_SUFFIX_RE = re.compile(r"-(high|medium|low|minimal)$", re.IGNORECASE)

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
    "paraglide",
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
    "credits.json",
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
    components: dict[str, CategoryStats] = field(
        default_factory=lambda: {name: CategoryStats() for name in ("agent", "console", "core", "database")}
    )
    repository_url: str = "https://github.com/affeldt28/syscraft"
    by_category: dict[str, CategoryStats] = field(default_factory=dict)
    prod_code: CategoryStats = field(default_factory=CategoryStats)
    test_code: CategoryStats = field(default_factory=CategoryStats)
    source_total: CategoryStats = field(default_factory=CategoryStats)
    all_text_total: CategoryStats = field(default_factory=CategoryStats)
    total_commits: int = 0
    first_commit_date: str = ""
    last_commit_date: str = ""
    unattributed_commits: int = 0
    unattributed_added: int = 0
    unattributed_removed: int = 0
    contributors: list[ContributorRecord] = field(default_factory=list)
    models: list[ModelRecord] = field(default_factory=list)
    credits: dict[str, Any] = field(default_factory=dict)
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


def parse_commit_attribution(log_out: str) -> list[tuple[list[str], str, int, int]]:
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


def normalize_model_id(raw: str) -> str:
    cleaned = raw.strip().lower()
    if not cleaned:
        return ""
    return EFFORT_SUFFIX_RE.sub("", cleaned)


def _merge_usage(
    target: dict[str, list[int]],
    model_id: str,
    sessions: int,
    turns: int,
    tokens: int,
) -> None:
    if not model_id or (sessions <= 0 and turns <= 0 and tokens <= 0):
        return
    bucket = target.setdefault(model_id, [0, 0, 0])
    bucket[0] += sessions
    bucket[1] += turns
    bucket[2] += tokens


def scan_antigravity_usage(root: Path, repo_marker: str) -> dict[str, list[int]]:
    totals: dict[str, list[int]] = {}
    if not root.is_dir():
        return totals

    for conv_dir in sorted(root.iterdir()):
        transcript = conv_dir / ".system_generated" / "logs" / "transcript.jsonl"
        if not transcript.is_file():
            continue
        try:
            text = transcript.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if repo_marker not in text.lower():
            continue

        is_top_level = False
        pending_turn = False
        session_models: set[str] = set()
        turns_by_model: dict[str, int] = defaultdict(int)
        tokens_by_model: dict[str, int] = defaultdict(int)

        for idx, line in enumerate(text.splitlines()):
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if not isinstance(ev, dict):
                continue
            ev_type = ev.get("type")
            ev_source = ev.get("source")
            if idx == 0 and ev_type == "USER_INPUT" and ev_source == "USER_EXPLICIT":
                is_top_level = True
            if ev_type == "USER_INPUT" and ev_source == "USER_EXPLICIT":
                pending_turn = True
            elif ev_type == "PLANNER_RESPONSE":
                model_id = normalize_model_id(str(ev.get("model") or ""))
                if not model_id:
                    continue
                session_models.add(model_id)
                step_tokens = (
                    int(ev.get("input_tokens") or 0)
                    + int(ev.get("cache_read_tokens") or 0)
                    + int(ev.get("output_tokens") or 0)
                )
                tokens_by_model[model_id] += step_tokens
                if pending_turn:
                    turns_by_model[model_id] += 1
                    pending_turn = False

        for model_id in session_models:
            _merge_usage(
                totals,
                model_id,
                1 if is_top_level else 0,
                turns_by_model.get(model_id, 0),
                tokens_by_model.get(model_id, 0),
            )
    return totals


def scan_codex_usage(roots: list[Path], repo_marker: str) -> dict[str, list[int]]:
    totals: dict[str, list[int]] = {}
    seen_sessions: set[str] = set()

    for root in roots:
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*.jsonl")):
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            if repo_marker not in text.lower():
                continue

            session_id = path.stem
            cwd = ""
            turns_by_model: dict[str, int] = defaultdict(int)
            max_tokens = 0
            last_model = ""

            for line in text.splitlines():
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(ev, dict):
                    continue
                ev_type = ev.get("type")
                payload = ev.get("payload")
                if not isinstance(payload, dict):
                    continue
                if ev_type == "session_meta":
                    if payload.get("id"):
                        session_id = str(payload["id"])
                    if payload.get("cwd"):
                        cwd = str(payload["cwd"]).lower()
                elif ev_type == "turn_context":
                    model_id = normalize_model_id(str(payload.get("model") or ""))
                    if model_id:
                        last_model = model_id
                        turns_by_model[model_id] += 1
                elif ev_type == "event_msg" and payload.get("type") == "token_count":
                    info = payload.get("info")
                    if isinstance(info, dict):
                        usage = info.get("total_token_usage")
                        if isinstance(usage, dict):
                            tot = usage.get("total_tokens")
                            if isinstance(tot, int) and tot > max_tokens:
                                max_tokens = tot

            if not cwd or repo_marker not in cwd:
                continue
            if session_id in seen_sessions:
                continue
            seen_sessions.add(session_id)

            if not turns_by_model and last_model:
                turns_by_model[last_model] = 0
            if not turns_by_model:
                continue

            primary_model = max(turns_by_model.items(), key=lambda item: (item[1], item[0]))[0]
            for model_id, turn_count in turns_by_model.items():
                _merge_usage(
                    totals,
                    model_id,
                    1,
                    turn_count,
                    max_tokens if model_id == primary_model else 0,
                )
    return totals


def scan_claude_usage(root: Path, repo_marker: str) -> dict[str, list[int]]:
    totals: dict[str, list[int]] = {}
    if not root.is_dir():
        return totals

    for path in sorted(root.rglob("*.jsonl")):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if repo_marker not in text.lower():
            continue

        matched_cwd = False
        pending_turn = False
        session_models: set[str] = set()
        turns_by_model: dict[str, int] = defaultdict(int)
        tokens_by_model: dict[str, int] = defaultdict(int)

        for line in text.splitlines():
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if not isinstance(ev, dict):
                continue
            cwd = str(ev.get("cwd") or "").lower()
            if cwd and repo_marker in cwd:
                matched_cwd = True
            ev_type = ev.get("type")
            if ev_type == "user" and not ev.get("isMeta"):
                pending_turn = True
            elif ev_type == "assistant":
                msg = ev.get("message")
                if not isinstance(msg, dict):
                    continue
                model_id = normalize_model_id(str(msg.get("model") or ""))
                if not model_id or model_id.startswith("<"):
                    continue
                session_models.add(model_id)
                usage = msg.get("usage")
                if isinstance(usage, dict):
                    step_tokens = (
                        int(usage.get("input_tokens") or 0)
                        + int(usage.get("cache_read_input_tokens") or 0)
                        + int(usage.get("cache_creation_input_tokens") or 0)
                        + int(usage.get("output_tokens") or 0)
                    )
                    tokens_by_model[model_id] += step_tokens
                if pending_turn:
                    turns_by_model[model_id] += 1
                    pending_turn = False

        if not matched_cwd:
            continue
        for model_id in session_models:
            _merge_usage(
                totals,
                model_id,
                1,
                turns_by_model.get(model_id, 0),
                tokens_by_model.get(model_id, 0),
            )
    return totals


def sync_usage_metadata() -> bool:
    repo_root = os.environ.get("SYSCRAFT_HOST_REPO_ROOT", "").strip()
    if not repo_root or not AGENT_LOGS_ROOT.is_dir():
        return False
    repo_marker = repo_root.rstrip("/").lower()

    scanned: dict[str, list[int]] = {}
    for provider_totals in (
        scan_antigravity_usage(AGENT_LOGS_ROOT / "antigravity", repo_marker),
        scan_codex_usage([AGENT_LOGS_ROOT / "codex", AGENT_LOGS_ROOT / "codex-old"], repo_marker),
        scan_claude_usage(AGENT_LOGS_ROOT / "claude", repo_marker),
    ):
        for model_id, (sessions, turns, tokens) in provider_totals.items():
            _merge_usage(scanned, model_id, sessions, turns, tokens)

    if not scanned:
        return False

    log_out = run_git(["log", "HEAD", "--numstat", "--format=%x1e%H%x1f%B%x1f"])
    committing_models: dict[str, tuple[str, str]] = {}
    if log_out:
        for commit_models, commit_agent, _, _ in parse_commit_attribution(log_out):
            for model_val in commit_models:
                norm = normalize_model_id(model_val)
                if norm and norm not in committing_models:
                    committing_models[norm] = (model_val.strip(), commit_agent or "Coding Agent")

    metadata = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    existing_entries = list(metadata.get("models", []))
    by_key: dict[str, dict[str, object]] = {}
    ordered_entries: list[dict[str, object]] = []
    for entry in existing_entries:
        norm = normalize_model_id(str(entry.get("id") or ""))
        if not norm:
            continue
        by_key[norm] = entry
        ordered_entries.append(entry)

    changed = False
    for norm, (sessions, turns, tokens) in sorted(scanned.items()):
        if norm not in committing_models:
            continue
        entry = by_key.get(norm)
        if entry is None:
            canonical_id, commit_agent = committing_models[norm]
            entry = {
                "id": canonical_id,
                "name": MODEL_DISPLAY_NAMES.get(norm, canonical_id),
                "agent": commit_agent,
                "sessions": None,
                "turns": None,
                "tokens": None,
            }
            by_key[norm] = entry
            ordered_entries.append(entry)
            changed = True

        for field_name, scanned_val in (("sessions", sessions), ("turns", turns), ("tokens", tokens)):
            if scanned_val <= 0:
                continue
            prev = entry.get(field_name)
            prev_int = prev if isinstance(prev, int) else 0
            merged = max(prev_int, scanned_val)
            if prev != merged:
                entry[field_name] = merged
                changed = True

    if not changed:
        return False

    metadata["models"] = ordered_entries
    BASELINE_PATH.write_text(json.dumps(metadata, indent="\t", ensure_ascii=False) + "\n", encoding="utf-8")
    return True


def load_models_and_git(stats: RepoStats) -> None:
    metadata = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    if metadata.get("repositoryUrl"):
        stats.repository_url = str(metadata["repositoryUrl"])

    if (ROOT / ".git").exists():
        credits = generate_credits(
            ROOT,
            PEOPLE_TOML_PATH,
            include_lines=True,
            use_github=False,
        )
        stats.git_available = True
    elif CREDITS_JSON_PATH.is_file():
        credits = json.loads(CREDITS_JSON_PATH.read_text(encoding="utf-8"))
    else:
        credits = {
            "schema_version": 1,
            "summary": {
                "total_commits": 0,
                "human_commits": 0,
                "ai_assisted_commits": 0,
                "lines_added": 0,
                "lines_deleted": 0,
                "first_commit_date": "",
                "last_commit_date": "",
                "lines_included": True,
                "github_enrichment": False,
            },
            "humans": [],
            "models": [],
        }

    stats.credits = credits
    summary = credits.get("summary", {})
    stats.total_commits = int(summary.get("total_commits", 0))
    stats.first_commit_date = str(summary.get("first_commit_date", ""))
    stats.last_commit_date = str(summary.get("last_commit_date", ""))

    stats.contributors = [
        ContributorRecord(
            name=str(h["display_name"]),
            commits=int(h["commit_count"]),
            lines_added=int(h["lines_added"]),
            lines_removed=int(h["lines_deleted"]),
            profile_url=str(h["url"]) if h.get("url") else None,
        )
        for h in credits.get("humans", [])
    ]

    stats.models = [
        ModelRecord(
            model_id=str(m["id"]),
            name=str(m["name"]),
            agent=str(m["agent"]),
            commits=int(m["commit_count"]),
            lines_added=int(m["lines_added"]),
            lines_removed=int(m["lines_deleted"]),
            sessions=int(m["sessions"]) if isinstance(m.get("sessions"), int) else None,
            turns=int(m["turns"]) if isinstance(m.get("turns"), int) else None,
            tokens=int(m["tokens"]) if isinstance(m.get("tokens"), int) else None,
        )
        for m in credits.get("models", [])
        if int(m.get("commit_count", 0)) > 0
    ]

    ai_commits = int(summary.get("ai_assisted_commits", 0))
    total_added = int(summary.get("lines_added", 0))
    total_deleted = int(summary.get("lines_deleted", 0))
    stats.unattributed_commits = max(0, stats.total_commits - ai_commits)
    stats.unattributed_added = max(0, total_added - sum(m.lines_added for m in stats.models))
    stats.unattributed_removed = max(0, total_deleted - sum(m.lines_removed for m in stats.models))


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
            root, _, rest = rel.partition("/")
            component = stats.components.get(rest.partition("/")[0])
            if root == "apps" and component is not None:
                component.files += 1
                component.total_lines += total_lines
                component.non_blank_lines += non_blank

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
    total_added = sum(m.lines_added for m in stats.models) + stats.unattributed_added
    total_removed = sum(m.lines_removed for m in stats.models) + stats.unattributed_removed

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
        "components": {
            name: {"files": data.files, "totalLines": data.total_lines, "nonBlankLines": data.non_blank_lines}
            for name, data in stats.components.items()
        },
        "contributors": contributors,
        "models": models,
        "credits": stats.credits,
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
    total_added = sum(m.lines_added for m in stats.models) + stats.unattributed_added
    total_removed = sum(m.lines_removed for m in stats.models) + stats.unattributed_removed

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

    lines.extend(
        [
            "",
            "> **Terminology:** A **session** is one chat thread opened with a coding agent in this project; a **turn** is one prompt-and-response cycle within a session. Lines added/removed exclude lockfiles and generated files.",
            "",
            "## Methodology & Ongoing Tracking",
            "",
            "1. **Git trailer attribution:** Commits, lines added, and lines removed per model are computed directly from `git log HEAD` using `Co-Authored-By` trailers defined in `AGENTS.md`:",
            "",
            "   ```text",
            "   Co-Authored-By: <Agent Name> (<model-id>) <noreply@provider-domain>",
            "   ```",
            "",
            "2. **Usage metadata (`docs/build-stats-baseline.json`):** Stores repository/contributor links and optional non-git usage telemetry (sessions, turns, and recorded token counts) keyed by model ID. Running `sh syscraft stats --write` automatically mounts local coding-agent logs read-only (Antigravity, OpenAI Codex, Claude Code) and updates aggregate totals monotonically without recording host paths or session IDs. Models with zero commits are omitted.",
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
    parser.add_argument("--sync-usage", action="store_true", help="Sync aggregate session/turn/token usage from mounted local coding-agent logs into docs/build-stats-baseline.json.")
    parser.add_argument("--no-sync-usage", action="store_true", help="Skip scanning mounted local coding-agent logs when running --write.")
    args = parser.parse_args(argv)

    if (args.write or args.sync_usage) and not args.no_sync_usage:
        if sync_usage_metadata():
            print(f"Synced aggregate model usage into {BASELINE_PATH.relative_to(ROOT)}.")

    if args.sync_usage and not args.write and not args.check:
        return 0

    def write_outputs() -> tuple[RepoStats, bool]:
        current_stats = collect_stats()
        report = render_report(current_stats)
        snippet = render_readme_snippet(current_stats)
        console_json = render_console_json(current_stats)
        credits_json = json.dumps(current_stats.credits, indent="\t", ensure_ascii=False) + "\n"
        updated_readme = splice_readme(README_PATH.read_text(encoding="utf-8"), snippet)

        modified = False
        if not REPORT_PATH.is_file() or REPORT_PATH.read_text(encoding="utf-8") != report:
            REPORT_PATH.write_text(report, encoding="utf-8")
            modified = True
        if not CREDITS_JSON_PATH.is_file() or CREDITS_JSON_PATH.read_text(encoding="utf-8") != credits_json:
            CREDITS_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
            CREDITS_JSON_PATH.write_text(credits_json, encoding="utf-8")
            modified = True
        if not CONSOLE_JSON_PATH.is_file() or CONSOLE_JSON_PATH.read_text(encoding="utf-8") != console_json:
            CONSOLE_JSON_PATH.write_text(console_json, encoding="utf-8")
            modified = True
        if README_PATH.read_text(encoding="utf-8") != updated_readme:
            README_PATH.write_text(updated_readme, encoding="utf-8")
            modified = True
        return current_stats, modified

    if args.write:
        stats, changed = write_outputs()
        if changed:
            stats, _ = write_outputs()
        print(
            f"Updated {REPORT_PATH.relative_to(ROOT)}, {CREDITS_JSON_PATH.relative_to(ROOT)}, "
            f"{CONSOLE_JSON_PATH.relative_to(ROOT)}, and {README_PATH.relative_to(ROOT)} "
            f"({stats.source_total.total_lines:,} source lines, {stats.total_commits:,} commits)."
        )
        return 0

    stats = collect_stats()
    report = render_report(stats)
    snippet = render_readme_snippet(stats)
    console_json = render_console_json(stats)
    credits_json = json.dumps(stats.credits, indent="\t", ensure_ascii=False) + "\n"

    if args.check:
        stale: list[str] = []
        if not REPORT_PATH.is_file() or REPORT_PATH.read_text(encoding="utf-8") != report:
            stale.append(str(REPORT_PATH.relative_to(ROOT)))
        if not CREDITS_JSON_PATH.is_file() or CREDITS_JSON_PATH.read_text(encoding="utf-8") != credits_json:
            stale.append(str(CREDITS_JSON_PATH.relative_to(ROOT)))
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
