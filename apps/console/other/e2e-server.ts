import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
const agent = spawn(`${root}/target/debug/ferrix-agent`, [], { env, stdio: 'ignore' });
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
	fixture.closeAllConnections();
	fixture.close();
	await rm(directory, { recursive: true, force: true });
	process.exit();
}
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
web.on('exit', () => void close());
