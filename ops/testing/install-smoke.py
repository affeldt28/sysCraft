"""Real installer smoke test beside a fresh disposable Docker-in-Docker daemon.

Uses the local source archive and a prebuilt, separately verified production image.
No public DNS, GitHub credentials, host ports or production data are used.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile


def run(arguments, **kwargs):
    return subprocess.run(arguments, check=True, **kwargs)


if os.environ.get('SYSCRAFT_INSTALL_SMOKE') != 'disposable-engine':
    raise RuntimeError('Use a disposable Docker engine for this test')
engine_name = subprocess.check_output(['docker', 'info', '--format', '{{.Name}}'], text=True).strip()
if engine_name != os.environ.get('SYSCRAFT_TEST_ENGINE_HOSTNAME'):
    raise RuntimeError('The selected Docker engine is not the expected disposable engine')
if Path('/etc/syscraft').exists() and any(Path('/etc/syscraft').iterdir()):
    raise RuntimeError('The installation fixture must start without service data')

run(['docker', 'image', 'tag', 'syscraft-installer-smoke:local', 'syscraft:local'])
with tempfile.TemporaryDirectory(prefix='syscraft-install-smoke-') as temporary:
    root = Path(temporary)
    archive_path = root / 'source.tar.gz'
    excluded = {'.git', 'node_modules', 'target', 'dist', '.syscraft', '.agents', '.codex', '.aws', '__pycache__', '.turbo', '.tanstack', 'test-results', 'playwright-report'}
    with tarfile.open(archive_path, 'w:gz') as archive:
        for current, directories, files in os.walk('/input'):
            directories[:] = [directory for directory in directories if directory not in excluded and not (directory.startswith('.') and directory != '.github')]
            for filename in files:
                if filename.startswith('.env') and filename != '.env.example':
                    continue
                source = Path(current) / filename
                archive.add(source, arcname='syscraft-main/' + str(source.relative_to('/input')), recursive=False)
    tools = root / 'bin'
    tools.mkdir()
    (tools / 'curl').write_text('''#!/usr/bin/python3
import os, shutil, sys
arguments = sys.argv[1:]
if not any(value.startswith('https://codeload.github.com/affeldt28/syscraft/') for value in arguments):
    raise RuntimeError('Unexpected fixture download')
shutil.copyfile(os.environ['SYSCRAFT_FIXTURE_ARCHIVE'], arguments[arguments.index('--output') + 1])
''')
    (tools / 'docker').write_text('''#!/usr/bin/python3
import os, sys
if sys.argv[1:3] == ['buildx', 'version']:
    print('Buildx fixture: builds are verified separately.')
elif sys.argv[1] == 'compose' and 'build' in sys.argv[2:]:
    print('Using the independently built production image for this fixture.')
else:
    os.execv('/usr/local/bin/docker', ['docker', *sys.argv[1:]])
''')
    for tool in tools.iterdir():
        tool.chmod(0o755)
    password = root / 'administrator-password'
    password.write_text('Fixture-administrator-password-12345\n')
    password.chmod(0o600)
    environment = {**os.environ, 'PATH': str(tools) + ':' + os.environ['PATH'],
                   'SYSCRAFT_PUBLIC_URL': 'https://localhost', 'SYSCRAFT_ADMIN_EMAIL': 'admin@fixture.example',
                   'SYSCRAFT_ADMIN_PASSWORD_FILE': str(password), 'SYSCRAFT_HTTPS_PROXY': 'caddy',
                   'SYSCRAFT_FIXTURE_ARCHIVE': str(archive_path)}
    run(['sh', '/input/install.sh', '--non-interactive'], env=environment)
    config = Path('/etc/syscraft')
    auth_hash = hashlib.sha256((config / 'auth-secret').read_bytes()).hexdigest()
    postgres = Path('/var/lib/syscraft/postgres')
    database_owner = postgres.stat().st_uid
    production = ['docker', 'compose', '-f', '/var/lib/syscraft/installer/current/ops/production/compose.yaml', '--profile', 'edge']
    health = subprocess.check_output(production + ['exec', '-T', 'caddy', 'wget', '--no-check-certificate', '-qO-', 'https://localhost/health'], env=environment, text=True)
    assert json.loads(health)['status'] == 'healthy'
    password.unlink()
    run(['sh', '/input/install.sh', '--non-interactive'], env=environment)
    assert hashlib.sha256((config / 'auth-secret').read_bytes()).hexdigest() == auth_hash
    assert postgres.stat().st_uid == database_owner
    counts = subprocess.check_output(production + ['exec', '-T', 'postgres', 'psql', '-U', 'syscraft_cluster_admin', '-d', 'syscraft', '-Atc', 'SELECT count(*) FROM "user"; SELECT count(*) FROM servers WHERE endpoint_ref = \'local\';'], env=environment, text=True).strip()
    assert counts.splitlines() == ['1', '1'], counts
    run(['/usr/local/bin/syscraft', 'down'], env=environment)
    assert (config / 'auth-secret').exists()
    assert postgres.exists()
    remaining = subprocess.check_output(['docker', 'ps', '-aq', '--filter', 'label=com.docker.compose.project=syscraft-production'], text=True).strip()
    assert not remaining, remaining
    print('Fresh install, HTTPS readiness, repeat install and teardown passed.')
