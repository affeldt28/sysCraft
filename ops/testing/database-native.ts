// Disposable TLS fixtures for the native SQLx connection boundary. Never targets existing servers.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

if (process.env.CI !== 'true')
	throw Error('Use CI=true to acknowledge disposable database fixtures');
const directory = await mkdtemp('/tmp/syscraft-native-db-'),
	containers: string[] = [],
	root = resolve(import.meta.dirname, '../..');
const admin = randomBytes(32).toString('hex'),
	monitor = randomBytes(32).toString('hex');
async function command(program: string, args: string[], env = process.env, cwd = root) {
	const child = spawn(program, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
	const stdout: Buffer[] = [],
		stderr: Buffer[] = [];
	child.stdout.on('data', (chunk) => stdout.push(chunk));
	child.stderr.on('data', (chunk) => stderr.push(chunk));
	const code = await new Promise<number | null>((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', resolve);
	});
	if (code !== 0) {
		const message = Buffer.concat([...stderr, ...stdout])
			.toString()
			.replaceAll(admin, '[REDACTED]')
			.replaceAll(monitor, '[REDACTED]');
		throw Error(`${program} failed: ${message.slice(-5000)}`);
	}
	return Buffer.concat(stdout).toString().trim();
}
try {
	await writeFile(`${directory}/admin-password`, admin, { mode: 0o600 });
	await writeFile(`${directory}/monitor-password`, monitor, { mode: 0o600 });
	await command('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-keyout',
		`${directory}/ca.key`,
		'-out',
		`${directory}/ca.crt`,
		'-days',
		'1',
		'-subj',
		'/CN=SysCraft disposable test CA',
	]);
	await command('openssl', [
		'req',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-keyout',
		`${directory}/server.key`,
		'-out',
		`${directory}/server.csr`,
		'-subj',
		'/CN=localhost',
	]);
	await writeFile(
		`${directory}/extensions`,
		'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n',
		{ mode: 0o600 },
	);
	await command('openssl', [
		'x509',
		'-req',
		'-in',
		`${directory}/server.csr`,
		'-CA',
		`${directory}/ca.crt`,
		'-CAkey',
		`${directory}/ca.key`,
		'-CAcreateserial',
		'-out',
		`${directory}/server.crt`,
		'-days',
		'1',
		'-extfile',
		`${directory}/extensions`,
	]);
	await command('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-keyout',
		`${directory}/untrusted-ca.key`,
		'-out',
		`${directory}/untrusted-ca.crt`,
		'-days',
		'1',
		'-subj',
		'/CN=Untrusted disposable test CA',
	]);
	await writeFile(
		`${directory}/postgres.sql`,
		`CREATE ROLE syscraft_monitor_probe LOGIN PASSWORD '${monitor}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;\nCREATE DATABASE syscraft_metadata_test;\n`,
		{ mode: 0o600 },
	);
	await writeFile(
		`${directory}/mariadb.sql`,
		`CREATE USER 'syscraft_monitor_probe'@'%' IDENTIFIED BY '${monitor}' REQUIRE SSL;\n`,
		{ mode: 0o600 },
	);
	const common = [
		'run',
		'--detach',
		'--label',
		'io.syscraft.integration=true',
		'--label',
		`io.syscraft.test-run=${directory.split('/').at(-1)}`,
		'--mount',
		`type=bind,source=${directory},target=/run/syscraft-fixture,readonly`,
	];
	const postgres = await command('docker', [
		...common,
		'--publish',
		'127.0.0.1::5432',
		'--env',
		'POSTGRES_PASSWORD_FILE=/tmp/syscraft-fixture/admin-password',
		'postgres:18',
		'bash',
		'-c',
		'cp -R /run/syscraft-fixture /tmp/syscraft-fixture && chown -R postgres:postgres /tmp/syscraft-fixture && chmod 600 /tmp/syscraft-fixture/server.key && cp /tmp/syscraft-fixture/postgres.sql /docker-entrypoint-initdb.d/01-fixture.sql && chown postgres:postgres /docker-entrypoint-initdb.d/01-fixture.sql && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/syscraft-fixture/server.crt -c ssl_key_file=/tmp/syscraft-fixture/server.key',
	]);
	containers.push(postgres);
	const maria = await command('docker', [
		...common,
		'--publish',
		'127.0.0.1::3306',
		'--env',
		'MARIADB_ROOT_PASSWORD_FILE=/tmp/syscraft-fixture/admin-password',
		'mariadb:11.8',
		'bash',
		'-c',
		'cp -R /run/syscraft-fixture /tmp/syscraft-fixture && chown -R mysql:mysql /tmp/syscraft-fixture && chmod 600 /tmp/syscraft-fixture/server.key && cp /tmp/syscraft-fixture/mariadb.sql /docker-entrypoint-initdb.d/01-fixture.sql && chown mysql:mysql /docker-entrypoint-initdb.d/01-fixture.sql && exec docker-entrypoint.sh mariadbd --ssl-ca=/tmp/syscraft-fixture/ca.crt --ssl-cert=/tmp/syscraft-fixture/server.crt --ssl-key=/tmp/syscraft-fixture/server.key --require-secure-transport=ON',
	]);
	containers.push(maria);
	const port = async (id: string, key: string) => {
		const data = JSON.parse(await command('docker', ['inspect', id]));
		return data[0].NetworkSettings.Ports[key][0].HostPort as string;
	};
	for (const [id, args] of [
		[postgres, ['pg_isready', '-U', 'postgres']],
		[maria, ['healthcheck.sh', '--connect', '--innodb_initialized']],
	] as const) {
		let ready = false;
		for (let attempt = 0; attempt < 90; attempt++) {
			try {
				await command('docker', ['exec', id, ...args]);
				ready = true;
				break;
			} catch {
				await new Promise((r) => setTimeout(r, 1000));
			}
		}
		if (!ready) throw Error('Disposable database fixture did not become ready');
	}
	const postgresPort = await port(postgres, '5432/tcp');
	await command(
		'bun',
		['other/initialize-db.ts'],
		{
			...process.env,
			DATABASE_URL: `postgresql://postgres:${admin}@127.0.0.1:${postgresPort}/syscraft_metadata_test`,
		},
		resolve(root, 'apps/console'),
	);
	process.stdout.write('Fresh schema initialization passed against disposable PostgreSQL.\n');
	const output = await command(
		'cargo',
		[
			'test',
			'--manifest-path',
			`${root}/Cargo.toml`,
			'-p',
			'syscraft-database',
			'--test',
			'native',
			'--locked',
			'--',
			'--ignored',
		],
		{
			...process.env,
			SYSCRAFT_NATIVE_DATABASE_TEST: '1',
			SYSCRAFT_NATIVE_DATABASE_DIRECTORY: directory,
			SYSCRAFT_NATIVE_POSTGRES_PORT: await port(postgres, '5432/tcp'),
			SYSCRAFT_NATIVE_MARIADB_PORT: await port(maria, '3306/tcp'),
		},
	);
	process.stdout.write(output + '\n');
} finally {
	const cleanup = await Promise.allSettled(
		containers.map((container) => command('docker', ['rm', '-fv', container])),
	);
	await rm(directory, { recursive: true, force: true });
	if (cleanup.some((result) => result.status === 'rejected')) {
		process.stderr.write('A disposable database fixture could not be removed.\n');
		process.exitCode = 1;
	}
}
