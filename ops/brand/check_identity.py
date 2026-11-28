"""Reject obsolete first-party identity; run inside a container."""
from pathlib import Path
import os
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
if not Path('/.dockerenv').is_file():
    raise RuntimeError('Run identity checks inside a container')
PREVIOUS = ''.join(map(chr, (102, 101, 114, 114, 105, 120)))
PATTERN = re.compile(PREVIOUS, re.IGNORECASE)
# Exact historical audit lines and private-state exclusion rules only.
EXCEPTIONS = {
    '.gitignore': {'.' + PREVIOUS + '/'},
    '.dockerignore': {'.' + PREVIOUS},
    'docs/brand/identity-before.json': {
        '    "' + PREVIOUS + '": 4,',
        '    "' + PREVIOUS + '": 928,',
        '    "' + PREVIOUS.upper() + '": 510,',
        '    "' + PREVIOUS.title() + '": 77',
        '    "' + PREVIOUS + '"',
    },
    'docs/brand/IDENTITY_MIGRATION_REPORT.md': {
        'Previous identity: **' + PREVIOUS.title() + '** (`' + PREVIOUS + '`, `' + PREVIOUS.upper() + '`).',
    },
}
EXCLUDED = {'.git', 'node_modules', 'target', 'dist', '.turbo', '.tanstack',
            '.aws', '.codex', '.agents', '.syscraft', '.' + PREVIOUS,
            '__pycache__', 'test-results', 'playwright-report', '.cache'}

def audit():
    failures = []
    allowed = 0
    for current, directories, files in os.walk(ROOT):
        directories[:] = [d for d in directories if d not in EXCLUDED]
        for name in [*directories, *files]:
            path = Path(current) / name
            rel = path.relative_to(ROOT).as_posix()
            if PATTERN.search(name):
                failures.append(f'{rel}: unintended filename')
            if not path.is_file() or path.is_symlink() or (name.startswith('.env') and name != '.env.example'):
                continue
            try:
                content = path.read_text()
            except (UnicodeError, OSError):
                continue
            for number, line in enumerate(content.splitlines(), 1):
                if PATTERN.search(line):
                    if line.strip() in {entry.strip() for entry in EXCEPTIONS.get(rel, set())}:
                        allowed += len(PATTERN.findall(line))
                    else:
                        failures.append(f'{rel}:{number}: unintended previous identity')
    return failures, allowed

if __name__ == '__main__':
    failures, allowed = audit()
    for failure in failures:
        print(failure, file=sys.stderr)
    print(f'Identity audit: {len(failures)} unintended references; {allowed} exact historical/private-state exclusions.')
    sys.exit(bool(failures))
