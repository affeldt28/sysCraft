#!/usr/bin/env python3
"""Zero-dependency Git-history and AI-model attribution generator for SysCraft.

Scans full Git history (and optionally GitHub PR metadata when GITHUB_TOKEN is
set in CI), validates opt-in human identities from `contributors/people.toml`
against `git blame`, and writes deterministic attribution data to
`contributors/credits.json`.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

try:
    import tomllib  # Python 3.11+
except ModuleNotFoundError:  # pragma: no cover - fallback for older Python 3
    tomllib = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PEOPLE_PATH = ROOT / "contributors" / "people.toml"
DEFAULT_OUTPUT_PATH = ROOT / "contributors" / "credits.json"
OPTIONAL_USAGE_PATH = ROOT / "docs" / "build-stats-baseline.json"

EXCLUDED_STAT_FILENAMES = {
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

NUMSTAT_RE = re.compile(r"^(\d+)\t(\d+)\t(.+)$")
TRAILER_RE = re.compile(
    r"^(Co-Authored-By|AI-Model|AI-Agent|Assisted-By|AI-Assisted-By|Signed-off-by)\s*:\s*(.+)$",
    re.IGNORECASE,
)
CO_AUTHOR_EMAIL_RE = re.compile(r"^(.+?)\s*<([^<>]+)>\s*$")
CO_AUTHOR_PAREN_MODEL_RE = re.compile(r"^(.+?)\s*\(([^()]+)\)\s*$")
GENERATED_FOOTER_RE = re.compile(
    r"(?:^|\s)(?:🤖\s*)?(?:Generated|Created|Written|Authored)\s+(?:with|by)\s+\[?([^\]\n(]+?)\]?(?:\([^)]*\))?(?:\s+using\s+([^\n]+))?$",
    re.IGNORECASE,
)
MERGE_BRANCH_RE = re.compile(
    r"Merge pull request #(\d+)\s+from\s+[^\s/]+/([a-z0-9._/-]+)",
    re.IGNORECASE,
)
GITHUB_NOREPLY_RE = re.compile(r"^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$", re.IGNORECASE)
EFFORT_SUFFIX_RE = re.compile(r"-(high|medium|low|minimal)$", re.IGNORECASE)

AI_EMAIL_MARKERS = (
    "codex@openai.com",
    "copilot@github.com",
    "noreply@anthropic.com",
    "claude@anthropic.com",
    "cursoragent@cursor.com",
    "agent@cursor.com",
    "gemini-code-assist[bot]",
    "copilot-swe-agent[bot]",
    "chatgpt-codex-connector[bot]",
    "devin-ai-integration[bot]",
    "sweep-ai[bot]",
    "coderabbitai[bot]",
)

NON_HUMAN_BOT_MARKERS = (
    "[bot]",
    "dependabot",
    "renovate",
    "github-actions",
)

KNOWN_MODEL_CATALOG: dict[str, tuple[str, str, str]] = {
    # normalized_id: (display_name, family, default_agent)
    "gpt-6.2-sol": ("GPT-6.2-Sol", "GPT / Codex", "OpenAI Codex"),
    "gpt-6.1-sol": ("GPT-6.1-Sol", "GPT / Codex", "OpenAI Codex"),
    "gpt-5-codex": ("GPT-5 Codex", "GPT / Codex", "OpenAI Codex"),
    "gpt-5": ("GPT-5", "GPT / Codex", "OpenAI Codex"),
    "gemini-4-neon": ("Gemini 4 Neon", "Gemini", "Antigravity"),
    "gemini-2.5-pro": ("Gemini 2.5 Pro", "Gemini", "Gemini"),
    "claude-opus-4-5": ("Claude Opus 4.5", "Claude Opus", "Claude Code"),
    "claude-opus-4-6": ("Claude Opus 4.6", "Claude Opus", "Claude Code"),
    "claude-sonnet-4-5": ("Claude Sonnet 4.5", "Claude Sonnet", "Claude Code"),
    "claude-sonnet-4": ("Claude Sonnet 4", "Claude Sonnet", "Claude Code"),
    "claude-code": ("Claude Code", "Claude", "Claude Code"),
    "github-copilot": ("GitHub Copilot", "Copilot", "GitHub Copilot"),
    "copilot": ("GitHub Copilot", "Copilot", "GitHub Copilot"),
    "cursor": ("Cursor", "Cursor", "Cursor"),
    "openai-codex": ("OpenAI Codex", "GPT / Codex", "OpenAI Codex"),
    "antigravity": ("Antigravity", "Gemini", "Antigravity"),
}


@dataclass
class PersonProfile:
    display_name: str
    github: str | None = None
    emails: list[str] = field(default_factory=list)
    url: str | None = None
    role: str | None = None
    start_line: int = 0
    end_line: int = 0
    verified: bool = False


@dataclass
class HumanRecord:
    canonical_id: str
    display_name: str
    github: str | None = None
    url: str | None = None
    role: str | None = None
    verified: bool = False
    commit_count: int = 0
    first_commit_date: str = ""
    last_commit_date: str = ""
    lines_added: int = 0
    lines_deleted: int = 0


@dataclass
class ModelRecord:
    model_id: str
    name: str
    family: str
    agent: str
    commit_count: int = 0
    first_commit_date: str = ""
    last_commit_date: str = ""
    lines_added: int = 0
    lines_deleted: int = 0
    sessions: int | None = None
    turns: int | None = None
    tokens: int | None = None


def run_git(repo_root: Path, args: list[str]) -> str | None:
    if not (repo_root / ".git").exists():
        return None
    proc = subprocess.run(
        ["git", "-c", f"safe.directory={repo_root}", *args],
        cwd=repo_root,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return None
    return proc.stdout


def extract_github_login(email: str) -> str | None:
    match = GITHUB_NOREPLY_RE.match(email.strip())
    if not match:
        return None
    login = match.group(1).strip()
    if login.endswith("[bot]"):
        return None
    return login


def is_excluded_stat_path(rel: str) -> bool:
    cleaned = rel.split(" => ")[-1].rstrip("}")
    path = Path(cleaned)
    return path.name in EXCLUDED_STAT_FILENAMES or path.suffix.lower() in BINARY_EXTENSIONS


def is_ai_email(email: str) -> bool:
    low = email.strip().lower()
    return any(marker in low for marker in AI_EMAIL_MARKERS)


def is_bot_identity(name: str, email: str) -> bool:
    low_name = name.strip().lower()
    low_email = email.strip().lower()
    if is_ai_email(low_email):
        return True
    return any(marker in low_name or marker in low_email for marker in NON_HUMAN_BOT_MARKERS)


def normalize_model_id(raw: str) -> str:
    cleaned = raw.strip().lower()
    if not cleaned:
        return ""
    cleaned = cleaned.replace("_", "-").replace(" ", "-")
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")
    cleaned = EFFORT_SUFFIX_RE.sub("", cleaned)
    aliases = {
        "claude-code": "claude-code",
        "anthropic-claude": "claude-code",
        "codex": "openai-codex",
        "chatgpt-codex": "openai-codex",
        "github-copilot": "github-copilot",
        "copilot-swe-agent": "github-copilot",
        "gemini-code-assist": "gemini-code-assist",
    }
    return aliases.get(cleaned, cleaned)


def infer_model_family(norm_id: str, agent: str) -> str:
    low_id = norm_id.lower()
    low_agent = agent.lower()
    if low_id in KNOWN_MODEL_CATALOG:
        return KNOWN_MODEL_CATALOG[low_id][1]
    if "claude" in low_id:
        if "opus" in low_id:
            return "Claude Opus"
        if "sonnet" in low_id:
            return "Claude Sonnet"
        if "haiku" in low_id:
            return "Claude Haiku"
        return "Claude"
    if "gpt" in low_id or "codex" in low_id or "o1" in low_id or "o3" in low_id or "o4" in low_id or "codex" in low_agent:
        return "GPT / Codex"
    if "gemini" in low_id or "antigravity" in low_id or "antigravity" in low_agent:
        return "Gemini"
    if "copilot" in low_id or "copilot" in low_agent:
        return "Copilot"
    if "cursor" in low_id or "cursor" in low_agent:
        return "Cursor"
    if "qwen" in low_id:
        return "Qwen"
    if "deepseek" in low_id:
        return "DeepSeek"
    if "llama" in low_id:
        return "Llama"
    return agent or "AI Model"


def resolve_model_metadata(raw_model: str, raw_agent: str) -> tuple[str, str, str, str]:
    norm_id = normalize_model_id(raw_model)
    if norm_id in KNOWN_MODEL_CATALOG:
        display_name, family, default_agent = KNOWN_MODEL_CATALOG[norm_id]
        agent = raw_agent.strip() or default_agent
        return norm_id, display_name, family, agent

    agent = raw_agent.strip()
    if not agent:
        if "claude" in norm_id:
            agent = "Claude Code"
        elif "gpt" in norm_id or "codex" in norm_id:
            agent = "OpenAI Codex"
        elif "gemini" in norm_id:
            agent = "Gemini"
        elif "copilot" in norm_id:
            agent = "GitHub Copilot"
        elif "cursor" in norm_id:
            agent = "Cursor"
        else:
            agent = "Coding Agent"

    family = infer_model_family(norm_id, agent)
    display_name = raw_model.strip()
    if display_name == display_name.lower():
        parts = []
        for token in re.split(r"[-_\s]+", display_name):
            if not token:
                continue
            if token in {"gpt", "ai", "llm"}:
                parts.append(token.upper())
            else:
                parts.append(token.capitalize())
        display_name = " ".join(parts) or norm_id
    return norm_id, display_name, family, agent


def _fallback_parse_people_toml(text: str) -> list[dict[str, Any]]:
    """Minimal fallback parser for [[people]] tables if Python < 3.11."""
    entries: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if not line:
            continue
        if line == "[[people]]":
            current = {}
            entries.append(current)
            continue
        if current is None or "=" not in line:
            continue
        key, val = [part.strip() for part in line.split("=", 1)]
        if val.startswith("[") and val.endswith("]"):
            items = re.findall(r'"([^"]*)"|\'([^\']*)\'', val)
            current[key] = [a or b for a, b in items]
        elif (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
            current[key] = val[1:-1]
    return entries


def _locate_people_blocks(text: str) -> list[tuple[int, int]]:
    """Return 1-based inclusive (start_line, end_line) spans for each [[people]] block."""
    lines = text.splitlines()
    starts: list[int] = []
    for idx, raw_line in enumerate(lines, start=1):
        stripped = raw_line.split("#", 1)[0].strip()
        if stripped == "[[people]]":
            starts.append(idx)
    spans: list[tuple[int, int]] = []
    for i, start in enumerate(starts):
        end = (starts[i + 1] - 1) if i + 1 < len(starts) else len(lines)
        spans.append((start, end))
    return spans


def _parse_blame_porcelain(blame_out: str) -> dict[int, tuple[str, str, str]]:
    """Map 1-based line numbers to (commit_sha, author_name, author_email)."""
    by_line: dict[int, tuple[str, str, str]] = {}
    commit_meta: dict[str, tuple[str, str]] = {}
    current_sha = ""
    current_line = 0
    author_name = ""
    author_mail = ""

    for line in blame_out.splitlines():
        if re.match(r"^[0-9a-f]{40}\s+\d+\s+\d+", line):
            parts = line.split()
            current_sha = parts[0]
            current_line = int(parts[2])
            if current_sha in commit_meta:
                author_name, author_mail = commit_meta[current_sha]
            else:
                author_name = ""
                author_mail = ""
        elif line.startswith("author "):
            author_name = line[len("author ") :].strip()
        elif line.startswith("author-mail "):
            author_mail = line[len("author-mail ") :].strip().strip("<>").lower()
        elif line.startswith("\t"):
            if current_sha:
                commit_meta[current_sha] = (author_name, author_mail)
                by_line[current_line] = (current_sha, author_name, author_mail)
    return by_line


def load_verified_people(repo_root: Path, people_path: Path) -> list[PersonProfile]:
    if not people_path.is_file():
        return []
    text = people_path.read_text(encoding="utf-8")
    if tomllib is not None:
        parsed = tomllib.loads(text)
        raw_people = parsed.get("people", [])
    else:
        raw_people = _fallback_parse_people_toml(text)

    if not isinstance(raw_people, list):
        return []

    spans = _locate_people_blocks(text)
    lines = text.splitlines()

    rel_people: str | None = None
    try:
        rel_people = people_path.resolve().relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        rel_people = None

    blame_map: dict[int, tuple[str, str, str]] = {}
    if rel_people:
        blame_out = run_git(repo_root, ["blame", "--line-porcelain", "--", rel_people])
        if blame_out:
            blame_map = _parse_blame_porcelain(blame_out)

    profiles: list[PersonProfile] = []
    for idx, entry in enumerate(raw_people):
        if not isinstance(entry, dict):
            continue
        display_name = str(entry.get("display_name") or "").strip()
        github = str(entry.get("github") or "").strip() or None
        raw_emails = entry.get("emails") or []
        if isinstance(raw_emails, str):
            raw_emails = [raw_emails]
        emails = [str(e).strip().lower() for e in raw_emails if str(e).strip()]
        url = str(entry.get("url") or "").strip() or None
        role = str(entry.get("role") or "").strip() or None

        start_line, end_line = spans[idx] if idx < len(spans) else (0, 0)
        allowed_emails = set(emails)
        allowed_handles = {github.lower()} if github else set()

        verified = False
        if (allowed_emails or allowed_handles) and start_line > 0 and blame_map:
            checked_any = False
            all_lines_match = True
            for line_no in range(start_line, end_line + 1):
                code_part = lines[line_no - 1].split("#", 1)[0].strip()
                if not code_part:
                    continue
                checked_any = True
                blame_info = blame_map.get(line_no)
                if not blame_info:
                    all_lines_match = False
                    break
                sha, author_name, author_mail = blame_info
                # Uncommitted lines cannot verify an identity claim yet.
                if sha == "0" * 40:
                    all_lines_match = False
                    break
                blame_login = extract_github_login(author_mail)
                email_match = author_mail in allowed_emails
                handle_match = bool(
                    (blame_login and blame_login.lower() in allowed_handles)
                    or (author_name.strip().lower() in allowed_handles)
                )
                if not (email_match or handle_match):
                    all_lines_match = False
                    break
            verified = checked_any and all_lines_match

        if not verified and display_name:
            print(
                f"Notice: contributors/people.toml entry for '{display_name}' is not verified by matching commit authorship; using raw Git identity.",
                file=sys.stderr,
            )

        profiles.append(
            PersonProfile(
                display_name=display_name,
                github=github,
                emails=emails,
                url=url,
                role=role,
                start_line=start_line,
                end_line=end_line,
                verified=verified,
            )
        )
    return profiles


def detect_models_in_text(body: str) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """Return (detected_models, human_co_authors) from commit message body.

    detected_models: list of (raw_model, raw_agent)
    human_co_authors: list of (name, email)
    """
    detected_models: list[tuple[str, str]] = []
    human_co_authors: list[tuple[str, str]] = []
    explicit_ai_model = ""
    explicit_ai_agent = ""

    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        trailer = TRAILER_RE.match(line)
        if trailer:
            key = trailer.group(1).lower()
            val = trailer.group(2).strip()
            if key == "co-authored-by":
                email_match = CO_AUTHOR_EMAIL_RE.match(val)
                co_name = email_match.group(1).strip() if email_match else val
                co_email = email_match.group(2).strip().lower() if email_match else ""
                paren = CO_AUTHOR_PAREN_MODEL_RE.match(co_name)
                if paren and (is_ai_email(co_email) or any(k in paren.group(1).lower() for k in ("codex", "claude", "copilot", "cursor", "antigravity", "gemini", "openai", "anthropic"))):
                    detected_models.append((paren.group(2).strip(), paren.group(1).strip()))
                elif is_ai_email(co_email) or any(
                    k in co_name.lower()
                    for k in ("claude", "openai codex", "github copilot", "copilot", "cursor", "antigravity", "gemini")
                ):
                    detected_models.append((co_name, co_name))
                elif not is_bot_identity(co_name, co_email):
                    human_co_authors.append((co_name, co_email))
                continue

            if key == "ai-model":
                explicit_ai_model = val
                continue
            if key == "ai-agent":
                explicit_ai_agent = val
                continue
            if key in {"assisted-by", "ai-assisted-by"}:
                paren = CO_AUTHOR_PAREN_MODEL_RE.match(val)
                if paren:
                    detected_models.append((paren.group(2).strip(), paren.group(1).strip()))
                else:
                    detected_models.append((val, ""))
                continue
            if key == "signed-off-by":
                email_match = CO_AUTHOR_EMAIL_RE.match(val)
                if email_match and is_ai_email(email_match.group(2)):
                    co_name = email_match.group(1).strip()
                    paren = CO_AUTHOR_PAREN_MODEL_RE.match(co_name)
                    if paren:
                        detected_models.append((paren.group(2).strip(), paren.group(1).strip()))
                    else:
                        detected_models.append((co_name, co_name))
                continue

        footer = GENERATED_FOOTER_RE.search(line)
        if footer:
            tool_name = footer.group(1).strip().rstrip(".")
            explicit_model = (footer.group(2) or "").strip().rstrip(".")
            if any(
                kw in tool_name.lower()
                for kw in ("claude", "codex", "copilot", "cursor", "gemini", "antigravity", "openai", "gpt")
            ):
                detected_models.append((explicit_model or tool_name, tool_name))

    if explicit_ai_model and not detected_models:
        detected_models.append((explicit_ai_model, explicit_ai_agent))

    if not detected_models:
        merge_match = MERGE_BRANCH_RE.search(body)
        if merge_match:
            branch = merge_match.group(2).lower()
            for prefix, model_id, agent in (
                ("codex/", "openai-codex", "OpenAI Codex"),
                ("claude/", "claude-code", "Claude Code"),
                ("copilot/", "github-copilot", "GitHub Copilot"),
                ("cursor/", "cursor", "Cursor"),
                ("antigravity/", "antigravity", "Antigravity"),
            ):
                if branch.startswith(prefix):
                    detected_models.append((model_id, agent))
                    break

    return detected_models, human_co_authors


def fetch_github_pr_metadata(token: str, repository: str) -> dict[str, dict[str, Any]]:
    """Optionally fetch merged PR bodies and authors keyed by merge_commit_sha."""
    if not token or not repository or "/" not in repository:
        return {}
    url = f"https://api.github.com/repos/{repository}/pulls?state=closed&per_page=100&sort=updated&direction=desc"
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "syscraft-credits-generator",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return {}

    if not isinstance(payload, list):
        return {}

    by_merge_sha: dict[str, dict[str, Any]] = {}
    for pr in payload:
        if not isinstance(pr, dict) or not pr.get("merged_at"):
            continue
        sha = str(pr.get("merge_commit_sha") or "").strip()
        if not sha:
            continue
        user = pr.get("user") if isinstance(pr.get("user"), dict) else {}
        by_merge_sha[sha] = {
            "body": str(pr.get("body") or ""),
            "login": str(user.get("login") or "").strip() or None,
        }
    return by_merge_sha


def load_optional_usage(repo_root: Path) -> dict[str, dict[str, int | None]]:
    usage_path = repo_root / "docs" / "build-stats-baseline.json"
    if not usage_path.is_file():
        return {}
    try:
        raw = json.loads(usage_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    out: dict[str, dict[str, int | None]] = {}
    for entry in raw.get("models", []):
        if not isinstance(entry, dict):
            continue
        norm = normalize_model_id(str(entry.get("id") or ""))
        if not norm:
            continue
        out[norm] = {
            "sessions": entry.get("sessions") if isinstance(entry.get("sessions"), int) else None,
            "turns": entry.get("turns") if isinstance(entry.get("turns"), int) else None,
            "tokens": entry.get("tokens") if isinstance(entry.get("tokens"), int) else None,
        }
    return out


def update_date_range(first_date: str, last_date: str, commit_date: str) -> tuple[str, str]:
    if not commit_date:
        return first_date, last_date
    if not first_date or commit_date < first_date:
        first_date = commit_date
    if not last_date or commit_date > last_date:
        last_date = commit_date
    return first_date, last_date


def generate_credits(
    repo_root: Path,
    people_path: Path,
    include_lines: bool = True,
    use_github: bool = True,
) -> dict[str, Any]:
    profiles = load_verified_people(repo_root, people_path)
    profile_by_email: dict[str, PersonProfile] = {}
    profile_by_github: dict[str, PersonProfile] = {}
    for prof in profiles:
        if not prof.verified:
            continue
        for email in prof.emails:
            profile_by_email[email.lower()] = prof
        if prof.github:
            profile_by_github[prof.github.lower()] = prof

    github_token = os.environ.get("GITHUB_TOKEN", "").strip() if use_github else ""
    github_repo = os.environ.get("GITHUB_REPOSITORY", "").strip() if use_github else ""
    pr_by_sha = fetch_github_pr_metadata(github_token, github_repo)
    github_enrichment = bool(pr_by_sha)

    usage_by_model = load_optional_usage(repo_root)

    git_args = ["log", "HEAD", "--format=%x1e%H%x1f%an%x1f%ae%x1f%cs%x1f%B%x1f"]
    if include_lines:
        git_args.insert(2, "--numstat")
    log_out = run_git(repo_root, git_args)
    if log_out is None:
        raise RuntimeError(f"Unable to read git history in {repo_root}")

    humans_by_key: dict[str, HumanRecord] = {}
    models_by_key: dict[str, ModelRecord] = {}

    total_commits = 0
    human_commits = 0
    ai_assisted_commits = 0
    total_added = 0
    total_deleted = 0
    first_commit_date = ""
    last_commit_date = ""

    def resolve_human(name: str, email: str, pr_login: str | None = None) -> HumanRecord:
        low_email = email.strip().lower()
        noreply_login = extract_github_login(low_email)
        login_candidate = pr_login or noreply_login

        prof = profile_by_email.get(low_email)
        if prof is None and login_candidate:
            prof = profile_by_github.get(login_candidate.lower())
        if prof is None and name.strip().lower() in profile_by_github:
            prof = profile_by_github[name.strip().lower()]

        if prof is not None and prof.verified:
            canonical_id = (prof.github or prof.display_name or name).strip().lower()
            rec = humans_by_key.get(canonical_id)
            if rec is None:
                rec = HumanRecord(
                    canonical_id=canonical_id,
                    display_name=prof.display_name or name.strip(),
                    github=prof.github or login_candidate,
                    url=prof.url or (f"https://github.com/{prof.github}" if prof.github else None),
                    role=prof.role,
                    verified=True,
                )
                humans_by_key[canonical_id] = rec
            return rec

        canonical_id = (login_candidate or name.strip() or low_email.split("@", 1)[0]).strip().lower()
        rec = humans_by_key.get(canonical_id)
        if rec is None:
            rec = HumanRecord(
                canonical_id=canonical_id,
                display_name=name.strip() or canonical_id,
                github=login_candidate,
                url=f"https://github.com/{login_candidate}" if login_candidate else None,
                role=None,
                verified=False,
            )
            humans_by_key[canonical_id] = rec
        return rec

    for raw_commit in log_out.split("\x1e"):
        if not raw_commit.strip():
            continue
        parts = raw_commit.split("\x1f", 5)
        if len(parts) < 6:
            continue
        sha, author_name, author_email, commit_date, body, numstat_block = parts
        sha = sha.strip()
        author_name = author_name.strip()
        author_email = author_email.strip()
        commit_date = commit_date.strip()

        total_commits += 1
        first_commit_date, last_commit_date = update_date_range(first_commit_date, last_commit_date, commit_date)

        added = 0
        deleted = 0
        if include_lines:
            for line in numstat_block.splitlines():
                m = NUMSTAT_RE.match(line.strip())
                if not m:
                    continue
                a, d, rel = int(m.group(1)), int(m.group(2)), m.group(3)
                if is_excluded_stat_path(rel):
                    continue
                added += a
                deleted += d
        total_added += added
        total_deleted += deleted

        pr_meta = pr_by_sha.get(sha, {})
        combined_body = body
        if pr_meta.get("body"):
            combined_body = f"{body}\n\n{pr_meta['body']}"

        detected_models, human_co_authors = detect_models_in_text(combined_body)

        if is_ai_email(author_email):
            detected_models.insert(0, (author_name, author_name))

        commit_humans: list[HumanRecord] = []
        seen_human_ids: set[str] = set()
        if not is_bot_identity(author_name, author_email):
            primary_human = resolve_human(author_name, author_email, pr_meta.get("login"))
            commit_humans.append(primary_human)
            seen_human_ids.add(primary_human.canonical_id)

        for co_name, co_email in human_co_authors:
            co_human = resolve_human(co_name, co_email)
            if co_human.canonical_id not in seen_human_ids:
                commit_humans.append(co_human)
                seen_human_ids.add(co_human.canonical_id)

        if commit_humans:
            human_commits += 1
            for idx, hrec in enumerate(commit_humans):
                hrec.commit_count += 1
                hrec.first_commit_date, hrec.last_commit_date = update_date_range(
                    hrec.first_commit_date, hrec.last_commit_date, commit_date
                )
                if idx == 0:
                    hrec.lines_added += added
                    hrec.lines_deleted += deleted

        if detected_models:
            ai_assisted_commits += 1
            seen_model_ids: set[str] = set()
            for idx, (raw_model, raw_agent) in enumerate(detected_models):
                norm_id, display_name, family, agent = resolve_model_metadata(raw_model, raw_agent)
                if not norm_id or norm_id in seen_model_ids:
                    continue
                seen_model_ids.add(norm_id)
                mrec = models_by_key.get(norm_id)
                if mrec is None:
                    usage = usage_by_model.get(norm_id, {})
                    mrec = ModelRecord(
                        model_id=norm_id,
                        name=display_name,
                        family=family,
                        agent=agent,
                        sessions=usage.get("sessions"),
                        turns=usage.get("turns"),
                        tokens=usage.get("tokens"),
                    )
                    models_by_key[norm_id] = mrec
                mrec.commit_count += 1
                mrec.first_commit_date, mrec.last_commit_date = update_date_range(
                    mrec.first_commit_date, mrec.last_commit_date, commit_date
                )
                if idx == 0:
                    mrec.lines_added += added
                    mrec.lines_deleted += deleted

    sorted_humans = sorted(
        humans_by_key.values(),
        key=lambda h: (-h.commit_count, -h.lines_added, h.canonical_id),
    )
    sorted_models = sorted(
        models_by_key.values(),
        key=lambda m: (-m.commit_count, -m.lines_added, m.model_id),
    )

    def pct(part: int, whole: int) -> float:
        if whole <= 0:
            return 0.0
        return round((part / whole) * 100.0, 2)

    return {
        "schema_version": 1,
        "summary": {
            "total_commits": total_commits,
            "human_commits": human_commits,
            "ai_assisted_commits": ai_assisted_commits,
            "lines_added": total_added,
            "lines_deleted": total_deleted,
            "first_commit_date": first_commit_date,
            "last_commit_date": last_commit_date,
            "lines_included": include_lines,
            "github_enrichment": github_enrichment,
        },
        "humans": [
            {
                "id": h.canonical_id,
                "display_name": h.display_name,
                "github": h.github,
                "url": h.url,
                "role": h.role,
                "verified": h.verified,
                "commit_count": h.commit_count,
                "first_commit_date": h.first_commit_date,
                "last_commit_date": h.last_commit_date,
                "lines_added": h.lines_added,
                "lines_deleted": h.lines_deleted,
                "percentage_share": pct(h.commit_count, total_commits),
            }
            for h in sorted_humans
        ],
        "models": [
            {
                "id": m.model_id,
                "name": m.name,
                "family": m.family,
                "agent": m.agent,
                "commit_count": m.commit_count,
                "first_commit_date": m.first_commit_date,
                "last_commit_date": m.last_commit_date,
                "lines_added": m.lines_added,
                "lines_deleted": m.lines_deleted,
                "percentage_share": pct(m.commit_count, total_commits),
                "ai_share_percentage": pct(m.commit_count, ai_assisted_commits),
                "sessions": m.sessions,
                "turns": m.turns,
                "tokens": m.tokens,
            }
            for m in sorted_models
        ],
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description="Generate deterministic human contributor and AI model attribution JSON from Git history."
    )
    parser.add_argument(
        "--repo",
        type=Path,
        default=ROOT,
        help="Path to the Git repository root (default: repository root).",
    )
    parser.add_argument(
        "--people",
        type=Path,
        default=None,
        help="Path to opt-in people.toml file (default: <repo>/contributors/people.toml).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output JSON path (default: <repo>/contributors/credits.json).",
    )
    parser.add_argument(
        "--no-lines",
        action="store_true",
        help="Skip --numstat line counting for faster execution on very large histories.",
    )
    parser.add_argument(
        "--no-github",
        action="store_true",
        help="Skip optional GitHub PR metadata enrichment even if GITHUB_TOKEN is set.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Exit non-zero if the output file is missing or differs from freshly generated credits.",
    )
    args = parser.parse_args(argv)

    repo_root = args.repo.resolve()
    people_path = (args.people or (repo_root / "contributors" / "people.toml")).resolve()
    output_path = (args.output or (repo_root / "contributors" / "credits.json")).resolve()

    credits = generate_credits(
        repo_root=repo_root,
        people_path=people_path,
        include_lines=not args.no_lines,
        use_github=not args.no_github,
    )
    rendered = json.dumps(credits, indent="\t", ensure_ascii=False) + "\n"

    if args.check:
        if not output_path.is_file() or output_path.read_text(encoding="utf-8") != rendered:
            print(
                f"Credits file is stale: {output_path}. Run: python3 scripts/generate_credits.py",
                file=sys.stderr,
            )
            return 1
        summary = credits["summary"]
        print(
            f"Credits are up to date ({summary['total_commits']} commits, "
            f"{len(credits['humans'])} humans, {len(credits['models'])} models)."
        )
        return 0

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(rendered, encoding="utf-8")
    summary = credits["summary"]
    print(
        f"Wrote {output_path} ({summary['total_commits']} commits, "
        f"{len(credits['humans'])} humans, {len(credits['models'])} models)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
