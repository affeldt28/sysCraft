import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { authOptions } from '../src/lib/server/auth';
import { decryptBackupSecret, encryptBackupSecret } from '../src/lib/server/backup-secrets';
import { repositorySpec } from '../src/lib/server/backups';
import { closeDatabase, database, initializeDatabase } from '../src/lib/server/db';
import * as schema from '../src/lib/server/db/schema';

function docker(args: string[], input?: Buffer) {
	const result = spawnSync('docker', args, { input, maxBuffer: 8 * 1024 * 1024 });
	assert.equal(result.status, 0, result.stderr.toString());
	return result.stdout;
}
const info = JSON.parse(docker(['info', '--format', '{{json .Labels}}']).toString());
assert(process.env.CI === 'true' && info.includes('io.syscraft.integration=true'));
const containers: string[] = [];
const password = randomBytes(32).toString('hex');
const login = 'disposable-recovery-admin-account';
const email = 'recovery-admin@example.test';
const origin = 'http://127.0.0.1:3011';
const executable = process.env.SYSCRAFT_RESTIC_BIN;
assert(executable && isAbsolute(executable), 'Use the pinned disposable Restic executable');
const media = mkdtempSync(join(tmpdir(), 'syscraft-recovery-media-'));
function restic(secret: string, args: string[]) {
	const result = spawnSync(executable!, ['--repo', join(media, 'repository'), ...args], {
		env: { ...process.env, RESTIC_PASSWORD: secret },
	});
	assert.equal(result.status, 0, result.stderr.toString());
	return result.stdout;
}

async function postgres() {
	const id = docker([
		'run',
		'-d',
		'--publish',
		'127.0.0.1::5432',
		'--label',
		'io.syscraft.integration=true',
		'-e',
		'POSTGRES_USER=syscraft_cluster_admin',
		'-e',
		'POSTGRES_DB=postgres',
		'-e',
		`POSTGRES_PASSWORD=${password}`,
		'postgres:18',
	])
		.toString()
		.trim();
	containers.push(id);
	for (let attempt = 0; attempt < 60; attempt++) {
		const ready = spawnSync('docker', [
			'exec',
			id,
			'pg_isready',
			'-h',
			'127.0.0.1',
			'-U',
			'syscraft_cluster_admin',
			'-d',
			'postgres',
		]);
		if (ready.status === 0) {
			const address = docker(['port', id, '5432/tcp']).toString().trim();
			assert.match(address, /^127\.0\.0\.1:\d+$/);
			docker(
				[
					'exec',
					'-i',
					id,
					'sh',
					'-ec',
					readFileSync(
						resolve(import.meta.dirname, '../../../ops/production/bootstrap.sh'),
						'utf8',
					),
				],
				Buffer.from(password + '\n'),
			);
			return { id, url: `postgresql://syscraft_control:${password}@${address}/syscraft` };
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	throw Error('Disposable PostgreSQL did not start');
}

const keyring = {
	BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
	SYSCRAFT_DATABASE_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
};
try {
	const source = await postgres();
	Object.assign(process.env, keyring, {
		DATABASE_URL: source.url,
		SYSCRAFT_DEV_MANAGED: '0',
		NODE_ENV: 'development',
		BETTER_AUTH_URL: origin,
		SYSCRAFT_ADMIN_EMAIL: email,
		SYSCRAFT_ADMIN_NAME: 'Recovery administrator',
	});
	const migration = spawnSync('bun', ['other/initialize-db.ts'], {
		cwd: import.meta.dirname + '/..',
	});
	assert.equal(migration.status, 0, migration.stderr.toString());
	await initializeDatabase();
	const setup = spawnSync('bun', ['other/setup-admin.ts'], {
		input: login,
		cwd: import.meta.dirname + '/..',
	});
	assert.equal(setup.status, 0, setup.stderr.toString());
	const subjectId = crypto.randomUUID();
	const secret = randomBytes(32).toString('hex');
	const serverId = crypto.randomUUID(),
		destinationId = crypto.randomUUID(),
		credentialId = crypto.randomUUID();
	const server = {
		id: serverId,
		name: 'Recovery fixture agent',
		hostname: 'recovery-agent.test',
		endpointRef: 'local',
	};
	await database().db.insert(schema.servers).values(server);
	await database().db.insert(schema.dockerResources).values({
		id: subjectId,
		serverId,
		name: 'Recovered repository',
		kind: 'backup_repository',
		projectId: subjectId,
		serverIdentity: 'recovery-test-agent',
	});
	await database()
		.db.insert(schema.backupSecrets)
		.values({
			id: credentialId,
			subjectId,
			purpose: 'repository',
			envelope: encryptBackupSecret({ purpose: 'repository', subjectId, password: secret }),
		});
	await database()
		.db.insert(schema.backupDestinations)
		.values({
			id: destinationId,
			serverId,
			name: 'Recovery fixture media',
			configuration: { type: 'local' },
		});
	restic(secret, ['init', '--repository-version=2']);
	const repositoryId = JSON.parse(restic(secret, ['cat', 'config']).toString()).id;
	await database().db.insert(schema.backupRepositories).values({
		id: subjectId,
		serverId,
		destinationId,
		credentialId,
		name: 'Recovered repository',
		repositoryIdentifier: repositoryId,
		health: 'ready',
	});
	await closeDatabase();
	const archive = docker([
		'exec',
		source.id,
		'pg_dump',
		'--format=custom',
		'--no-owner',
		'--no-privileges',
		'--username=syscraft_cluster_admin',
		'--dbname=syscraft',
	]);
	assert(archive.length > 100 && !archive.includes(keyring.SYSCRAFT_DATABASE_ENCRYPTION_KEY));
	docker(['rm', '-fv', source.id]);
	containers.splice(containers.indexOf(source.id), 1);

	const target = await postgres();
	docker(
		[
			'exec',
			'-i',
			target.id,
			'pg_restore',
			'--exit-on-error',
			'--single-transaction',
			'--no-owner',
			'--no-privileges',
			'--username=syscraft_cluster_admin',
			'--role=syscraft_control',
			'--dbname=syscraft',
		],
		archive,
	);
	process.env.DATABASE_URL = target.url;
	await initializeDatabase();
	const [restored] = await database().db.select().from(schema.backupSecrets);
	assert(restored);
	assert.deepEqual(decryptBackupSecret(restored.envelope, subjectId, 'repository'), {
		schema: 'syscraft-backup-secret-v1',
		purpose: 'repository',
		subjectId,
		password: secret,
	});
	assert.throws(() =>
		decryptBackupSecret(restored.envelope, subjectId, 'repository', {
			...process.env,
			SYSCRAFT_DATABASE_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
		}),
	);
	const [restoredServer] = await database().db.select().from(schema.servers);
	assert(
		restoredServer &&
			Object.entries(server).every(
				([key, value]) => restoredServer[key as keyof typeof server] === value,
			),
	);
	const recoveredRepository = await repositorySpec(subjectId);
	assert.equal(
		JSON.parse(restic(recoveredRepository.password, ['cat', 'config']).toString()).id,
		repositoryId,
	);
	const auth = betterAuth({
		...authOptions(process.env),
		database: drizzleAdapter(database().db, { provider: 'pg', schema }),
	});
	const response = await auth.handler(
		new Request(`${origin}/api/auth/sign-in/email`, {
			method: 'POST',
			headers: { origin, 'content-type': 'application/json' },
			body: JSON.stringify({ email, password: login }),
		}),
	);
	assert.equal(response.status, 200);
	assert.equal((await response.json()).user.email, email);
	process.stdout.write(
		'Recovered PostgreSQL metadata, administrator authentication and reconnected the independent encrypted repository from a replacement database.\n',
	);
} finally {
	await closeDatabase();
	for (const id of containers) docker(['rm', '-fv', id]);
	rmSync(media, { recursive: true, force: true });
}
