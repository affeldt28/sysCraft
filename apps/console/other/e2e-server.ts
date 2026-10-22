import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mutationFixture } from './docker-mutation-fixture';

const connection = process.env.FERRIX_TEST_DATABASE_URL;
if (
	!connection ||
	!['127.0.0.1', 'localhost'].includes(new URL(connection).hostname) ||
	!['/ferrix_e2e', '/ferrix_hosting_e2e'].includes(new URL(connection).pathname)
)
	throw new Error('Use a dedicated loopback ferrix_e2e database in FERRIX_TEST_DATABASE_URL');
const directory = await mkdtemp(join(tmpdir(), 'ferrix-e2e-'));
const root = resolve('../..');
const env = {
	...process.env,
	NODE_ENV: 'development',
	FERRIX_MODE: 'live',
	FERRIX_DEV_MANAGED: '0',
	FERRIX_E2E_CACHE_DIR: resolve('node_modules/.vite-e2e'),
	FERRIX_AGENT_STATE: join(directory, 'state/operations.json'),
	FERRIX_AGENTS: '',
	DATABASE_URL: connection,
	BETTER_AUTH_URL: 'http://127.0.0.1:3011',
	BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
	FERRIX_DATABASE_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
	FERRIX_AGENT_TOKEN: randomBytes(32).toString('hex'),
	FERRIX_AGENT_ID: 'e2e-agent',
	FERRIX_AGENT_SOCKET: join(directory, 'agent.sock'),
	FERRIX_DOCKER_SOCKET:
		process.env.FERRIX_TEST_BROWSER_HOSTING === '1'
			? process.env.FERRIX_TEST_DOCKER_SOCKET!
			: join(directory, 'docker.sock'),
	FERRIX_ADMIN_EMAIL: 'e2e@example.test',
	FERRIX_ADMIN_NAME: 'E2E administrator',
};
env.FERRIX_AGENTS = JSON.stringify({
	local: {
		transport: 'unix',
		socket: env.FERRIX_AGENT_SOCKET,
		identity: env.FERRIX_AGENT_ID,
		tokenEnv: 'FERRIX_AGENT_TOKEN',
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
await run('bun', ['other/migrate.ts']);
await run('bun', ['other/setup-admin.ts'], 'isolated-e2e-password-123!');
await run('cargo', [
	'build',
	'--manifest-path',
	`${root}/Cargo.toml`,
	'-p',
	'ferrix-agent',
	'--locked',
]);
const hosting = process.env.FERRIX_TEST_BROWSER_HOSTING === '1';
if (
	hosting &&
	(!env.FERRIX_DOCKER_SOCKET?.startsWith('/tmp/ferrix-docker-test.') ||
		new URL(connection).pathname !== '/ferrix_hosting_e2e')
)
	throw Error('Hosting browser tests require their dedicated test database and Docker socket');
const fixture = mutationFixture().server;
if (!hosting)
	await new Promise<void>((resolve, reject) => {
		fixture.once('error', reject);
		fixture.listen(env.FERRIX_DOCKER_SOCKET, resolve);
	});
let agentBridge: ReturnType<typeof createServer> | undefined;
let testAgentId: string | undefined;
const agentName = `ferrix-e2e-agent-${crypto.randomUUID()}`;
if (hosting) {
	const image = process.env.FERRIX_TEST_AGENT_IMAGE,
		engine = process.env.FERRIX_TEST_ENGINE_CONTAINER;
	if (!image?.startsWith('sha256:') || !engine?.match(/^[a-f0-9]{64}$/))
		throw Error('Disposable Linux test agent and engine required');
	const values = {
		FERRIX_AGENT_TOKEN: env.FERRIX_AGENT_TOKEN,
		FERRIX_AGENT_ID: env.FERRIX_AGENT_ID,
		FERRIX_AGENT_SOCKET: '/var/run/ferrix-e2e-agent/agent.sock',
		FERRIX_AGENT_STATE: '/var/run/ferrix-e2e-agent/state/operations.json',
		FERRIX_DOCKER_SOCKET: '/var/run/docker.sock',
		FERRIX_HOSTING_HTTP_PORT: '8080',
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
		agentBridge!.listen(env.FERRIX_AGENT_SOCKET, resolve);
	});
}
if (hosting) {
	const args = [
		'create',
		'--init',
		'--name',
		agentName,
		'--label',
		'io.ferrix.integration=true',
		'--network',
		`container:${process.env.FERRIX_TEST_ENGINE_CONTAINER}`,
		'--volumes-from',
		process.env.FERRIX_TEST_ENGINE_CONTAINER!,
		'--env-file',
		join(directory, 'agent.env'),
		process.env.FERRIX_TEST_AGENT_IMAGE!,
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
	const idFile = process.env.FERRIX_TEST_AGENT_ID_FILE;
	if (!idFile?.startsWith('/tmp/ferrix-docker-test.'))
		throw Error('Dedicated agent cleanup record required');
	await writeFile(idFile, testAgentId, { mode: 0o600 });
}
const agent = hosting
	? spawn('docker', ['start', '--attach', testAgentId!], { stdio: 'ignore' })
	: spawn(`${root}/target/debug/ferrix-agent`, [], { env, stdio: 'ignore' });

if (process.env.FERRIX_TEST_AGENT_PID_FILE)
	await writeFile(process.env.FERRIX_TEST_AGENT_PID_FILE, String(agent.pid), { mode: 0o600 });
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
