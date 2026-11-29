import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { inventorySchema } from '@syscraft/api-contract';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { eq } from 'drizzle-orm';
import { requestAgent } from '../src/lib/server/agent';
import { authOptions } from '../src/lib/server/auth';
import { decryptBackupSecret } from '../src/lib/server/backup-secrets';
import {
	commandRepository,
	createRepository,
	repositorySpec,
	requestBackup,
	requestRestore,
	saveBackupPolicy,
} from '../src/lib/server/backups';
import { closeDatabase, database, initializeDatabase } from '../src/lib/server/db';
import * as schema from '../src/lib/server/db/schema';
import { enqueue, ownedResources, tick } from '../src/lib/server/operations';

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
const socket = join(media, 'agent.sock');
const agentIdentity = 'recovery-test-agent';
const agentToken = randomBytes(32).toString('hex');
const backupRoot = join(media, 'backups');
let agent: ChildProcess | undefined;
let fixtureVolume: string | undefined;
const globals = globalThis as typeof globalThis & {
	__sysCraftWorker?: ReturnType<typeof setInterval>;
};

async function startAgent() {
	agent = spawn(resolve(import.meta.dirname, '../../../target/debug/syscraft-agent'), [], {
		env: {
			...process.env,
			SYSCRAFT_AGENT_ID: agentIdentity,
			SYSCRAFT_AGENT_TOKEN: agentToken,
			SYSCRAFT_AGENT_SOCKET: socket,
			SYSCRAFT_AGENT_STATE: join(media, 'state', 'operations.json'),
			SYSCRAFT_BACKUP_ROOT: backupRoot,
		},
		stdio: 'ignore',
	});
	await new Promise<void>((resolve, reject) => {
		agent!.once('spawn', resolve);
		agent!.once('error', reject);
	});
	for (let attempt = 0; attempt < 50; attempt++) {
		const status = await requestAgent('local', '/api/v1/status', crypto.randomUUID()).catch(
			() => null,
		);
		if ((status as { identity?: string } | null)?.identity === agentIdentity) return;
		assert.equal(agent.exitCode, null, 'Recovery agent exited');
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw Error('Recovery agent did not accept its enrolled credential');
}

async function stopAgent() {
	const running = agent;
	agent = undefined;
	if (!running?.pid || running.exitCode !== null || running.signalCode !== null) return;
	const stopped = new Promise((resolve) => running.once('exit', resolve));
	running.kill('SIGTERM');
	await stopped;
}

async function waitForOperation(id: string) {
	for (let attempt = 0; attempt < 60; attempt++) {
		await tick();
		const [operation] = await database()
			.db.select()
			.from(schema.operations)
			.where(eq(schema.operations.id, id));
		assert(operation);
		if (operation.status === 'Succeeded') return operation;
		assert(
			['Pending', 'Running'].includes(operation.status),
			`Recovery operation failed: ${operation.errorCode}`,
		);
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw Error('Recovery operation did not complete');
}

function restic(repository: string, secret: string, args: string[]) {
	const result = spawnSync(
		executable!,
		['--repo', join(backupRoot, 'repositories', repository), ...args],
		{
			env: { ...process.env, RESTIC_PASSWORD: secret },
		},
	);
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
		SYSCRAFT_RECOVERY_AGENT_TOKEN: agentToken,
		SYSCRAFT_AGENTS: JSON.stringify({
			local: {
				transport: 'unix',
				socket,
				identity: agentIdentity,
				tokenEnv: 'SYSCRAFT_RECOVERY_AGENT_TOKEN',
			},
		}),
	});
	globals.__sysCraftWorker = setInterval(() => {
		// The drill dispatches the worker explicitly across the database cutover.
	}, 1000000);
	globals.__sysCraftWorker.unref();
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
	const [administrator] = await database()
		.db.select()
		.from(schema.user)
		.where(eq(schema.user.email, email));
	assert(administrator);
	const serverId = crypto.randomUUID();
	const server = {
		id: serverId,
		name: 'Recovery fixture agent',
		hostname: 'recovery-agent.test',
		endpointRef: 'local',
	};
	await database().db.insert(schema.servers).values(server);
	await startAgent();
	const name = `syscraft-recovery-${serverId}`;
	const created = await enqueue(
		{
			serverId,
			idempotencyKey: crypto.randomUUID(),
			request: { action: 'volume_create', name },
		},
		administrator.id,
	);
	await waitForOperation(created.id);
	fixtureVolume = name;
	const volumeList = [
		'volume',
		'ls',
		'--filter',
		'label=io.syscraft.managed=true',
		'--format',
		'{{.Name}}',
	];
	const originalVolumes = docker(volumeList).toString().trim().split('\n').sort();
	assert(originalVolumes.includes(name));
	const initial = await createRepository(
		{
			idempotencyKey: crypto.randomUUID(),
			serverId,
			name: 'Recovered repository',
			destination: { type: 'local' },
		},
		administrator.id,
	);
	await waitForOperation(initial.id);
	const subjectId = initial.resourceId;
	const originalRepository = await repositorySpec(subjectId);
	const secret = originalRepository.password;
	const repositoryId = JSON.parse(restic(subjectId, secret, ['cat', 'config']).toString()).id;
	const policy = await saveBackupPolicy(
		{
			name: 'Recovery snapshot',
			repositoryId: subjectId,
			source: { resourceType: 'configuration', resourceId: serverId },
			cron: '0 * * * *',
			timezone: 'UTC',
			consistency: 'offline',
			enabled: false,
			retention: { last: 1, hourly: 0, daily: 0, weekly: 0, monthly: 0, yearly: 0 },
			limits: {
				timeout_seconds: 120,
				temporary_bytes: 10485760,
				upload_kib: 0,
				download_kib: 0,
			},
		},
		administrator.id,
	);
	const captured = await requestBackup(
		{
			idempotencyKey: crypto.randomUUID(),
			policyId: policy.id,
			acknowledgeDowntime: false,
		},
		administrator.id,
	);
	await waitForOperation(captured.id);
	const [snapshot] = await database()
		.db.select()
		.from(schema.backupSnapshots)
		.where(eq(schema.backupSnapshots.policyId, policy.id));
	assert(snapshot);
	const queued = await requestRestore(
		{
			idempotencyKey: crypto.randomUUID(),
			snapshotId: snapshot.id,
			mode: 'files',
			targetName: 'Recover configuration files',
			acknowledgeDataLoss: false,
			acknowledgeDowntime: false,
		},
		administrator.id,
	);
	assert.equal(queued.status, 'Pending');
	await stopAgent();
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
	const [restoredServer] = await database()
		.db.select()
		.from(schema.servers)
		.where(eq(schema.servers.id, serverId));
	assert(
		restoredServer &&
			Object.entries(server).every(
				([key, value]) => restoredServer[key as keyof typeof server] === value,
			),
	);
	const recoveredRepository = await repositorySpec(subjectId);
	assert.equal(
		JSON.parse(restic(subjectId, recoveredRepository.password, ['cat', 'config']).toString())
			.id,
		repositoryId,
	);
	await startAgent();
	const inventory = inventorySchema.parse(
		await requestAgent('local', '/api/v1/docker/volumes', crypto.randomUUID()),
	);
	const volume = (await ownedResources(serverId)).find((item) => item.id === created.resourceId);
	assert(volume && volume.serverIdentity === agentIdentity);
	assert(
		inventory.items.some(
			(item) =>
				item.kind === 'volume' &&
				item.id === volume.dockerId &&
				item.labels['io.syscraft.resource-id'] === volume.id &&
				item.labels['io.syscraft.project-id'] === volume.projectId,
		),
	);
	const verified = await waitForOperation(queued.id);
	assert.equal(verified.result?.verification, 'files_verified');
	assert.equal(typeof verified.result?.bytes, 'number');
	const check = await commandRepository(
		{ idempotencyKey: crypto.randomUUID(), repositoryId: subjectId, command: 'check_data' },
		administrator.id,
	);
	const checked = await waitForOperation(check.id);
	assert.deepEqual(checked.result, { verification: 'repository_checked', full_data: true });
	assert.deepEqual(docker(volumeList).toString().trim().split('\n').sort(), originalVolumes);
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
		'Recovered PostgreSQL metadata and administrator authentication, reconnected the agent, and ran a recovered operation against the independent encrypted repository.\n',
	);
} finally {
	await stopAgent();
	if (globals.__sysCraftWorker) clearInterval(globals.__sysCraftWorker);
	await closeDatabase();
	if (fixtureVolume) docker(['volume', 'rm', fixtureVolume]);
	for (const id of containers) docker(['rm', '-fv', id]);
	rmSync(media, { recursive: true, force: true });
}
