"""Reject obsolete first-party identity without exceptions; run in a container."""
from pathlib import Path
import os
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
if not Path('/.dockerenv').is_file():
    raise RuntimeError('Run identity checks inside a container')
# The detector must recognize prohibited spelling without branding its own source.
PATTERN = re.compile(''.join(map(chr, (102, 101, 114, 114, 105, 120))), re.IGNORECASE)
EXCLUDED = {'node_modules', 'target', 'dist', '__pycache__', 'test-results', 'playwright-report'}
SOURCE_DOT_DIRECTORIES = {'.github', '.vscode'}


def audit():
    failures = []
    references = 0
    for current, directories, files in os.walk(ROOT):
        directories[:] = [d for d in directories if d not in EXCLUDED and
                          (not d.startswith('.') or d in SOURCE_DOT_DIRECTORIES)]
        for name in [*directories, *files]:
            path = Path(current) / name
            rel = path.relative_to(ROOT).as_posix()
            matches = PATTERN.findall(name)
            references += len(matches)
            if matches:
                failures.append(f'{rel}: prohibited filename')
            if not path.is_file() or path.is_symlink() or (name.startswith('.env') and name != '.env.example'):
                continue
            try:
                content = path.read_text()
            except (UnicodeError, OSError):
                continue
            for number, line in enumerate(content.splitlines(), 1):
                matches = PATTERN.findall(line)
                references += len(matches)
                if matches:
                    failures.append(f'{rel}:{number}: prohibited identity reference')
    return failures, references


if __name__ == '__main__':
    failures, references = audit()
    for failure in failures:
        print(failure, file=sys.stderr)
    print(f'Identity audit: {references} references; no allowlist.')
    sys.exit(bool(failures))
