"""Installer shell tests. Run in a fresh container with /input mounted read-only.

Docker/download commands are fixtures; no host packages or real service data change.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


if os.environ.get("SYSCRAFT_INSTALLER_TEST") != "isolated" or not Path("/.dockerenv").exists():
    raise RuntimeError("Run only in a fresh isolated installer-test container")
if Path("/var/lib/syscraft").exists() or Path("/usr/local/bin/syscraft").exists():
    raise RuntimeError("Installer tests require an empty container without service mounts")

SOURCE = Path("/input")
DATA = Path("/var/lib/syscraft")
CONFIG = Path("/etc/syscraft")
MOCK = f"#!{sys.executable}\n" + r'''
import hashlib, json, os, pathlib, shutil, sys
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
log = pathlib.Path(os.environ['FIXTURE_LOG'])
with log.open('a') as output:
    output.write(json.dumps([name, *args]) + '\n')
if name in ('curl', 'wget'):
    if name == 'curl':
        destination = args[args.index('--output') + 1]
    else:
        destination = next(arg.split('=', 1)[1] for arg in args if arg.startswith('--output-document='))
    if any(arg.endswith('/gpg') for arg in args):
        pathlib.Path(destination).write_text('fixture-public-key')
    elif os.environ.get('FAIL_DOWNLOAD') == '1':
        sys.exit(22)
    else:
        shutil.copyfile(os.environ['FIXTURE_ARCHIVE'], destination)
elif name == 'ss':
    port = os.environ.get('FIXTURE_BUSY_PORT', '')
    if port:
        print(f'LISTEN 0 128 0.0.0.0:{port} 0.0.0.0:*')
elif name == 'docker':
    if args[:2] == ['context', 'inspect']:
        print(os.environ.get('FIXTURE_CONTEXT', 'unix:///var/run/docker.sock'))
    elif args[:2] == ['compose', 'version']:
        print(os.environ.get('FIXTURE_COMPOSE_VERSION', '2.30.0'))
    elif args and args[0] == 'inspect':
        print('sha256:previous-image')
    elif args and args[0] == 'compose':
        root = pathlib.Path('/var/lib/syscraft')
        if args[-1] == '--tag':
            print(os.environ.get('FIXTURE_AVAILABLE_TAG', 'v0.2.0'))
        elif args[-3:] == ['ps', '-q', 'console']:
            print('previous-console')
        elif args[-3:] == ['ps', '-q', 'postgres']:
            print('running-postgres')
        elif 'pg_dump' in args:
            print('-- fixture pg_dump')
        elif 'psql' in args:
            print(os.environ.get('FIXTURE_LIVE_MIGRATIONS', '1'))
        elif args[-1] == 'prepare':
            for key in ('auth-secret', 'agent-token', 'app.env', 'agent.env'):
                target = pathlib.Path('/etc/syscraft') / key
                if not target.exists(): target.write_text('persistent-secret')
        elif args[-1] == 'setup':
            value = sys.stdin.read()
            target = root / 'postgres' / 'administrator'
            if not target.exists():
                if len(value) < 12: sys.exit(1)
                target.write_text(hashlib.sha256(value.encode()).hexdigest())
        elif 'up' in args and '--no-build' not in args and os.environ.get('FAIL_UP') == '1':
            sys.exit(1)
elif name == 'dpkg-query':
    sys.exit(1)
elif name == 'dpkg':
    print('arm64')
elif name == 'apt-get' and 'docker-ce' in args:
    shutil.copyfile(os.environ['DOCKER_FIXTURE'], pathlib.Path(sys.argv[0]).parent / 'docker')
    (pathlib.Path(sys.argv[0]).parent / 'docker').chmod(0o755)
'''


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for command in ('uname', 'id', 'mkdir', 'chmod', 'cat', 'cmp', 'grep', 'flock', 'mktemp', 'tar', 'gzip', 'rm', 'sed', 'install', 'readlink', 'ln', 'mv', 'sh', 'dirname', 'touch', 'awk', 'sha256sum', 'df', 'date', 'ls', 'tr'):
            executable = shutil.which(command)
            if executable:
                (self.bin / command).symlink_to(executable)
        for command in ('docker', 'curl', 'wget', 'apt-get', 'dpkg', 'dpkg-query', 'ss'):
            script = self.bin / command
            script.write_text(MOCK)
            script.chmod(0o755)
        self.password = self.root / 'password'
        self.password.write_text('private-installer-password\n')
        self.password.chmod(0o600)
        self.archive = self.root / 'source.tar.gz'
        with tarfile.open(self.archive, 'w:gz') as archive:
            for relative in ('install.sh', 'Dockerfile', 'syscraft', 'ops/production/compose.yaml', 'ops/production/Caddyfile', 'ops/containers/healthcheck.ts', 'apps/console/drizzle/0000_syscraft.sql', 'apps/console/drizzle/meta/_journal.json'):
                archive.add(SOURCE / relative, arcname='syscraft-main/' + relative)
        self.log = self.root / 'commands'
        self.env = {**os.environ, 'PATH': str(self.bin), 'SYSCRAFT_PUBLIC_URL': 'https://panel.example.com', 'SYSCRAFT_ADMIN_EMAIL': 'admin@example.com', 'SYSCRAFT_ADMIN_PASSWORD_FILE': str(self.password), 'SYSCRAFT_NONINTERACTIVE': '1', 'SYSCRAFT_MIN_FREE_MB': '1', 'FIXTURE_ARCHIVE': str(self.archive), 'FIXTURE_LOG': str(self.log), 'DOCKER_FIXTURE': str(self.bin / 'docker-template')}
        (self.bin / 'docker-template').write_text(MOCK)
        (self.bin / 'docker-template').chmod(0o755)
        self.addCleanup(lambda: shutil.rmtree(DATA, ignore_errors=True))
        self.addCleanup(lambda: shutil.rmtree(CONFIG, ignore_errors=True))
        self.addCleanup(lambda: shutil.rmtree(Path("/run/syscraft"), ignore_errors=True))
        self.addCleanup(lambda: Path('/usr/local/bin/syscraft').unlink(missing_ok=True))

    def execute(self, **changes):
        result = subprocess.run(['/bin/sh', str(SOURCE / 'install.sh'), '--non-interactive'], env={**self.env, **changes}, capture_output=True, text=True, timeout=20)
        self.assertNotIn('private-installer-password', result.stdout + result.stderr)
        return result

    def commands(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_fresh_install_and_repeat_preserve_data_secrets_and_administrator(self):
        first = self.execute()
        self.assertEqual(first.returncode, 0, first.stderr)
        current = (DATA / 'installer/current').resolve()
        secret = (CONFIG / 'auth-secret').read_text()
        administrator = (DATA / 'postgres/administrator').read_text()
        self.assertEqual(administrator, hashlib.sha256(b'private-installer-password').hexdigest())
        self.assertTrue((DATA / 'caddy/data').is_dir())
        self.assertEqual((CONFIG).stat().st_mode & 0o777, 0o700)
        self.assertEqual((DATA / 'postgres').stat().st_mode & 0o777, 0o711)
        os.chown(DATA / 'postgres', 999, 999)
        self.assertTrue((CONFIG / 'install-complete').is_file())
        self.assertTrue(any('--profile' in command and 'edge' in command and 'caddy' in command for command in self.commands()))
        self.password.unlink()
        second = self.execute(SYSCRAFT_PUBLIC_URL='', SYSCRAFT_ADMIN_EMAIL='', SYSCRAFT_ADMIN_PASSWORD_FILE='')
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual((CONFIG / 'auth-secret').read_text(), secret)
        self.assertEqual((DATA / 'postgres/administrator').read_text(), administrator)
        self.assertEqual((DATA / 'postgres').stat().st_uid, 999)
        self.assertEqual((DATA / 'installer/previous').resolve(), current)
        self.assertNotEqual((DATA / 'installer/current').resolve(), current)
        self.assertFalse(any('private-installer-password' in entry.read_text() for entry in (CONFIG).iterdir() if entry.is_file()))

    def test_wget_fallback_and_external_proxy(self):
        (self.bin / 'curl').unlink()
        result = self.execute(SYSCRAFT_HTTPS_PROXY='external')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(any(command[0] == 'wget' for command in self.commands()))
        self.assertFalse(any('edge' in command for command in self.commands()))

    def test_refuses_remote_daemon_port_conflict_checksum_mismatch_and_invalid_origin(self):
        for values in (
            {'FIXTURE_CONTEXT': 'tcp://remote:2375'},
            {'SYSCRAFT_PUBLIC_URL': 'http://panel.example.com'},
            {'SYSCRAFT_REF': '../main'},
            {'FIXTURE_BUSY_PORT': '443'},
            {'SYSCRAFT_RELEASE_SHA256': '0' * 64},
        ):
            with self.subTest(values=values):
                result = self.execute(**values)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((CONFIG / 'install-complete').exists())

    def test_download_or_start_failure_does_not_replace_active_release(self):
        self.assertEqual(self.execute().returncode, 0)
        current = (DATA / 'installer/current').resolve()
        for values in ({'FAIL_DOWNLOAD': '1'}, {'FAIL_UP': '1'}):
            with self.subTest(values=values):
                self.assertNotEqual(self.execute(**values).returncode, 0)
                self.assertEqual((DATA / 'installer/current').resolve(), current)
                self.assertTrue((DATA / 'postgres/administrator').exists())

    def test_configuration_is_data_not_shell_code(self):
        marker = self.root / 'must-not-exist'
        name = f"Owner ' $(touch {marker})"
        result = self.execute(SYSCRAFT_ADMIN_NAME=name)
        self.assertEqual(result.returncode, 0, result.stderr)
        wrapper = subprocess.run(['/bin/sh', '/usr/local/bin/syscraft', 'logs'], env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(wrapper.returncode, 0, wrapper.stderr)
        self.assertFalse(marker.exists())
        self.assertEqual((CONFIG / 'admin-name').read_text().strip(), name)

    def update(self, tag, **changes):
        return subprocess.run(
            ['/bin/sh', '/usr/local/bin/syscraft', 'update', tag],
            env={**self.env, **changes}, capture_output=True, text=True, timeout=20,
        )

    def rollback(self, **changes):
        return subprocess.run(
            ['/bin/sh', '/usr/local/bin/syscraft', 'rollback'],
            env={**self.env, **changes}, capture_output=True, text=True, timeout=20,
        )

    def test_update_requires_offered_tag_and_preserves_installation_and_supports_safe_rollback(self):
        self.assertEqual(self.execute().returncode, 0)
        current = (DATA / 'installer/current').resolve()
        administrator = (DATA / 'postgres/administrator').read_text()
        self.assertNotEqual(self.update('v0.1.0').returncode, 0)
        self.assertEqual((DATA / 'installer/current').resolve(), current)

        self.log.write_text('')
        updated = self.update('v0.2.0', SYSCRAFT_PUBLIC_URL='https://override.example.com')
        self.assertEqual(updated.returncode, 0, updated.stderr)
        self.assertEqual((DATA / 'installer/previous').resolve(), current)
        self.assertEqual((DATA / 'installer/current/source-ref').read_text().strip(), 'v0.2.0')
        self.assertEqual((DATA / 'postgres/administrator').read_text(), administrator)
        self.assertEqual((CONFIG / 'public-url').read_text().strip(), 'https://panel.example.com')
        self.assertFalse(any(command[-1] == 'setup' for command in self.commands()))
        self.assertTrue(any(any(arg.endswith('/refs/tags/v0.2.0') for arg in command)
                            for command in self.commands()))
        self.assertTrue(any(p.name.startswith('pre-upgrade-') and p.name.endswith('.sql.gz') for p in (DATA / 'backups').iterdir()))

        # Refuses rollback if live database migrations advanced beyond previous release.
        refused_rb = self.rollback(FIXTURE_LIVE_MIGRATIONS='2')
        self.assertNotEqual(refused_rb.returncode, 0)
        self.assertIn('schema migrations advanced', refused_rb.stderr)

        # Safe rollback succeeds when database schema remains compatible.
        rb = self.rollback()
        self.assertEqual(rb.returncode, 0, rb.stderr)
        self.assertEqual((DATA / 'installer/current').resolve(), current)
        history = (DATA / 'installer/upgrade-history.jsonl').read_text().splitlines()
        self.assertGreaterEqual(len(history), 3)

    def test_update_rejects_changed_schema_and_restores_runtime_on_failure(self):
        self.assertEqual(self.execute().returncode, 0)
        current = (DATA / 'installer/current').resolve()
        failed = self.update('v0.2.0', FAIL_UP='1')
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn('previous runtime is running', failed.stderr)
        self.assertTrue(any(command[:3] == ['docker', 'image', 'tag'] for command in self.commands()))
        self.assertEqual((DATA / 'installer/current').resolve(), current)

        baseline = current / 'apps/console/drizzle/0000_syscraft.sql'
        baseline.write_text('different schema')
        self.log.write_text('')
        refused = self.update('v0.2.0')
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('changes the database baseline', refused.stderr)
        self.assertFalse(any('build' in command for command in self.commands()))
        self.assertEqual((DATA / 'installer/current').resolve(), current)

    def test_installs_missing_docker_from_official_packages(self):
        (self.bin / 'docker').unlink()
        result = self.execute()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(any(command[:3] == ['apt-get', 'install', '-y'] and 'docker-ce' in command and 'docker-compose-plugin' in command for command in self.commands()))
        self.assertIn('download.docker.com/linux/debian', Path('/etc/apt/sources.list.d/docker.sources').read_text())


if __name__ == '__main__':
    unittest.main()
