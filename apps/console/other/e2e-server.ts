import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mutationFixture } from './docker-mutation-fixture';

const connection = process.env.SYSCRAFT_TEST_DATABASE_URL;
if (
	!connection ||
	!['127.0.0.1', 'localhost'].includes(new URL(connection).hostname) ||
	!['/syscraft_e2e', '/syscraft_hosting_e2e'].includes(new URL(connection).pathname)
)
	throw new Error('Use a dedicated loopback syscraft_e2e database in SYSCRAFT_TEST_DATABASE_URL');
const realBackup = process.env.SYSCRAFT_TEST_BACKUP_VOLUME === '1';
if (realBackup) {
	const engine = spawnSync('docker', [
		'--host',
		'unix:///var/run/docker.sock',
		'info',
		'--format',
		'{{json .Labels}}',
	]);
	if (
		process.env.CI !== 'true' ||
		engine.status !== 0 ||
		!engine.stdout.toString().includes('"io.syscraft.integration=true"')
	)
		throw Error('Volume backup browser tests require a dedicated Docker test engine');
}
const directory = await mkdtemp(join(tmpdir(), 'syscraft-e2e-'));
const volumeRoot =
	realBackup && process.env.SYSCRAFT_TEST_NATIVE_VOLUME !== '1'
		? join(directory, 'volumes')
		: undefined;
if (volumeRoot) await mkdir(volumeRoot);
const root = resolve('../..');
const env = {
	...process.env,
	NODE_ENV: 'development',
	SYSCRAFT_DEV_MANAGED: '0',
	SYSCRAFT_E2E_CACHE_DIR: resolve('node_modules/.vite-e2e'),
	SYSCRAFT_AGENT_STATE: join(directory, 'state/operations.json'),
	SYSCRAFT_BACKUP_ROOT: join(directory, 'backups'),
	SYSCRAFT_VOLUME_ROOT: volumeRoot,
	SYSCRAFT_AGENTS: '',
	DATABASE_URL: connection,
	BETTER_AUTH_URL: 'http://127.0.0.1:3011',
	BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
	SYSCRAFT_DATABASE_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
	SYSCRAFT_AGENT_TOKEN: randomBytes(32).toString('hex'),
	SYSCRAFT_AGENT_ID: 'e2e-agent',
	SYSCRAFT_AGENT_SOCKET: join(directory, 'agent.sock'),
	SYSCRAFT_DOCKER_SOCKET: realBackup
		? '/var/run/docker.sock'
		: process.env.SYSCRAFT_TEST_BROWSER_HOSTING === '1'
			? process.env.SYSCRAFT_TEST_DOCKER_SOCKET!
			: join(directory, 'docker.sock'),
	SYSCRAFT_ADMIN_EMAIL: 'e2e@example.test',
	SYSCRAFT_ADMIN_NAME: 'E2E administrator',
};
env.SYSCRAFT_AGENTS = JSON.stringify({
	local: {
		transport: 'unix',
		socket: env.SYSCRAFT_AGENT_SOCKET,
		identity: env.SYSCRAFT_AGENT_ID,
		tokenEnv: 'SYSCRAFT_AGENT_TOKEN',
	},
});
const run = (command: string, args: string[], input?: string) =>
	new Promise<void>((resolve, reject) => {
		const child = spawn(command, args, { env, stdio: ['pipe', 'inherit', 'inherit'] });
		if (input) child.stdin.write(input);
		child.stdin.end();
		child.on('error', reject);
		child.on('exit', (code) =>
			code === 0 ? resolve() : reject(new Error(`Test setup command failed (${code})`)),
		);
	});
await run('bun', ['other/initialize-db.ts']);
await run('bun', ['other/setup-admin.ts'], 'isolated-e2e-password-123!');
await run('cargo', [
	'build',
	'--manifest-path',
	`${root}/Cargo.toml`,
	'-p',
	'syscraft-agent',
	'--locked',
]);
const hosting = process.env.SYSCRAFT_TEST_BROWSER_HOSTING === '1';
if (
	hosting &&
	(!env.SYSCRAFT_DOCKER_SOCKET?.startsWith('/tmp/syscraft-docker-test.') ||
		new URL(connection).pathname !== '/syscraft_hosting_e2e')
)
	throw Error('Hosting browser tests require their dedicated test database and Docker socket');
const fixture = mutationFixture().server;
if (!hosting && !realBackup)
	await new Promise<void>((resolve, reject) => {
		fixture.once('error', reject);
		fixture.listen(env.SYSCRAFT_DOCKER_SOCKET, resolve);
	});
let agentBridge: ReturnType<typeof createServer> | undefined;
let testAgentId: string | undefined;
const agentName = `syscraft-e2e-agent-${crypto.randomUUID()}`;
if (hosting) {
	const image = process.env.SYSCRAFT_TEST_AGENT_IMAGE,
		engine = process.env.SYSCRAFT_TEST_ENGINE_CONTAINER;
	if (!image?.startsWith('sha256:') || !engine?.match(/^[a-f0-9]{64}$/))
		throw Error('Disposable Linux test agent and engine required');
	const values = {
		SYSCRAFT_AGENT_TOKEN: env.SYSCRAFT_AGENT_TOKEN,
		SYSCRAFT_AGENT_ID: env.SYSCRAFT_AGENT_ID,
		SYSCRAFT_AGENT_SOCKET: '/run/syscraft-e2e-agent/agent.sock',
		SYSCRAFT_AGENT_STATE: '/run/syscraft-e2e-agent/state/operations.json',
		SYSCRAFT_DOCKER_SOCKET: '/var/run/docker.sock',
		SYSCRAFT_HOSTING_HTTP_PORT: '8080',
	};
	await writeFile(
		join(directory, 'agent.env'),
		Object.entries(values)
			.map(([k, v]) => `${k}=${v}`)
			.join('\n') + '\n',
		{ mode: 0o600 },
	);
	agentBridge = createServer({ allowHalfOpen: true }, (client) => {
		const upstream = createConnection({ host: '127.0.0.1', port: 19081, allowHalfOpen: true });
		client.pipe(upstream).pipe(client);
		client.on('error', () => upstream.destroy());
		upstream.on('error', () => client.destroy());
	});
	await new Promise<void>((resolve, reject) => {
		agentBridge!.once('error', reject);
		agentBridge!.listen(env.SYSCRAFT_AGENT_SOCKET, resolve);
	});
}
if (hosting) {
	const args = [
		'create',
		'--init',
		'--name',
		agentName,
		'--label',
		'io.syscraft.integration=true',
		'--network',
		`container:${process.env.SYSCRAFT_TEST_ENGINE_CONTAINER}`,
		'--volumes-from',
		process.env.SYSCRAFT_TEST_ENGINE_CONTAINER!,
		'--env-file',
		join(directory, 'agent.env'),
		process.env.SYSCRAFT_TEST_AGENT_IMAGE!,
	];
	const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'inherit'] });
	let output = '';
	child.stdout.on('data', (chunk) => {
		output += chunk;
	});
	const code = await new Promise<number | null>((resolve, reject) => {
		child.once('error', reject);
		child.once('exit', resolve);
	});
	if (code !== 0 || !/^[a-f0-9]{64}$/.test(output.trim()))
		throw Error('Could not allocate isolated test agent');
	testAgentId = output.trim();
	const idFile = process.env.SYSCRAFT_TEST_AGENT_ID_FILE;
	if (!idFile?.startsWith('/tmp/syscraft-docker-test.'))
		throw Error('Dedicated agent cleanup record required');
	await writeFile(idFile, testAgentId, { mode: 0o600 });
}
const agent = hosting
	? spawn('docker', ['start', '--attach', testAgentId!], { stdio: 'ignore' })
	: spawn(`${root}/target/debug/syscraft-agent`, [], {
			env,
			stdio: realBackup ? ['ignore', 'ignore', 'inherit'] : 'ignore',
		});

if (process.env.SYSCRAFT_TEST_AGENT_PID_FILE)
	await writeFile(process.env.SYSCRAFT_TEST_AGENT_PID_FILE, String(agent.pid), { mode: 0o600 });
const web = spawn('bun', ['run', 'dev:app', '--port', '3011', '--strictPort'], {
	env,
	stdio: 'inherit',
});
let closing = false;
async function close() {
	if (closing) return;
	closing = true;
	web.kill('SIGINT');
	agent.kill('SIGTERM');
	if (hosting)
		await run('docker', ['rm', '--force', testAgentId!]).catch(() => {
			/* The isolated agent may already have exited. */
		});
	agentBridge?.close();
	fixture.closeAllConnections();
	fixture.close();
	await rm(directory, { recursive: true, force: true });
	process.exit();
}
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
web.on('exit', () => void close());
