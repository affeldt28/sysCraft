#!/usr/bin/env python3
"""Unit tests for scripts/generate_credits.py."""

from __future__ import annotations

import subprocess
import tempfile
import unittest
from pathlib import Path

from generate_credits import generate_credits


def git(repo: Path, *args: str, author_name: str = "Alice", author_email: str = "alice@example.com", date: str = "2026-01-10T12:00:00Z") -> None:
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "GIT_AUTHOR_NAME": author_name,
        "GIT_AUTHOR_EMAIL": author_email,
        "GIT_COMMITTER_NAME": author_name,
        "GIT_COMMITTER_EMAIL": author_email,
        "GIT_AUTHOR_DATE": date,
        "GIT_COMMITTER_DATE": date,
    }
    subprocess.run(["git", *args], cwd=repo, env=env, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


class GenerateCreditsTests(unittest.TestCase):
    def test_verified_and_spoofed_people_entries_and_model_traces(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            git(repo, "init")
            git(repo, "config", "commit.gpgsign", "false")

            (repo / "contributors").mkdir()
            (repo / "contributors" / "people.toml").write_text(
                '[[people]]\n'
                'display_name = "Alice Real"\n'
                'github = "alice-dev"\n'
                'emails = ["alice@example.com"]\n'
                'url = "https://example.com/alice"\n'
                'role = "Maintainer"\n',
                encoding="utf-8",
            )
            (repo / "app.ts").write_text("export const a = 1;\n", encoding="utf-8")
            git(
                repo,
                "add",
                ".",
            )
            git(
                repo,
                "commit",
                "-m",
                "feat: initial commit\n\nCo-Authored-By: OpenAI Codex (gpt-6.2-sol) <codex@openai.com>",
                author_name="Alice",
                author_email="alice@example.com",
                date="2026-01-01T10:00:00Z",
            )

            # Mallory attempts to spoof Bob's display_name in people.toml.
            with (repo / "contributors" / "people.toml").open("a", encoding="utf-8") as handle:
                handle.write(
                    '\n[[people]]\n'
                    'display_name = "Spoofed Bob"\n'
                    'github = "bob-real"\n'
                    'emails = ["bob@example.com"]\n'
                    'role = "Spoofed Role"\n'
                )
            git(repo, "add", "contributors/people.toml")
            git(
                repo,
                "commit",
                "-m",
                "chore: add bob entry\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)",
                author_name="Mallory",
                author_email="mallory@example.com",
                date="2026-01-02T10:00:00Z",
            )

            # Bob commits without a verified people.toml entry (still must be counted!).
            (repo / "app.ts").write_text("export const a = 2;\nexport const b = 3;\n", encoding="utf-8")
            git(repo, "add", "app.ts")
            git(
                repo,
                "commit",
                "-m",
                "fix: bob change\n\nCo-Authored-By: Antigravity (gemini-4-neon) <176961590+gemini-code-assist[bot]@users.noreply.github.com>",
                author_name="Bob",
                author_email="bob@example.com",
                date="2026-01-03T10:00:00Z",
            )

            # Pure AI-agent commit (authored directly by an AI email).
            (repo / "bot.ts").write_text("export const bot = true;\n", encoding="utf-8")
            git(repo, "add", "bot.ts")
            git(
                repo,
                "commit",
                "-m",
                "chore: automated patch",
                author_name="Claude Opus 4.5",
                author_email="noreply@anthropic.com",
                date="2026-01-04T10:00:00Z",
            )

            data = generate_credits(repo, repo / "contributors" / "people.toml", include_lines=True, use_github=False)
            self.assertEqual(data["summary"]["total_commits"], 4)
            self.assertEqual(data["summary"]["human_commits"], 3)
            self.assertEqual(data["summary"]["ai_assisted_commits"], 4)

            humans = {h["display_name"]: h for h in data["humans"]}
            self.assertIn("Alice Real", humans)
            self.assertTrue(humans["Alice Real"]["verified"])
            self.assertEqual(humans["Alice Real"]["role"], "Maintainer")

            # Spoofed Bob entry must NOT be trusted, while Bob's commit is still counted as "Bob".
            self.assertNotIn("Spoofed Bob", humans)
            self.assertIn("Bob", humans)
            self.assertFalse(humans["Bob"]["verified"])
            self.assertEqual(humans["Bob"]["commit_count"], 1)

            # Pure AI commit must not show up as a human contributor.
            self.assertNotIn("Claude Opus 4.5", humans)

            models = {m["id"]: m for m in data["models"]}
            self.assertEqual(models["gpt-6.2-sol"]["family"], "GPT / Codex")
            self.assertEqual(models["gemini-4-neon"]["family"], "Gemini")
            self.assertEqual(models["claude-code"]["family"], "Claude")
            self.assertEqual(models["claude-opus-4.5"]["family"], "Claude Opus")
            self.assertEqual(models["claude-opus-4.5"]["commit_count"], 1)

            # Fast --no-lines toggle skips line counts cleanly.
            fast = generate_credits(repo, repo / "contributors" / "people.toml", include_lines=False, use_github=False)
            self.assertFalse(fast["summary"]["lines_included"])
            self.assertEqual(fast["summary"]["lines_added"], 0)
            self.assertEqual(fast["summary"]["total_commits"], 4)


if __name__ == "__main__":
    unittest.main()
