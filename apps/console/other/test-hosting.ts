import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { proxyObservationSchema } from '@syscraft/api-contract';

const socket = process.env.SYSCRAFT_TEST_DOCKER_SOCKET;
if (!socket?.startsWith('/')) throw Error('Dedicated test Docker Unix socket required');
async function http(
	socketPath: string,
	path: string,
	body?: unknown,
	headers: Record<string, string> = {},
) {
	return new Promise<{ status: number; value: Record<string, unknown> }>((resolve, reject) => {
		const req = request(
			{
				socketPath,
				path,
				method: body ? 'POST' : 'GET',
				headers: { 'content-type': 'application/json', ...headers },
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c) => chunks.push(c));
				res.on('end', () =>
					resolve({
						status: res.statusCode!,
						value: JSON.parse(Buffer.concat(chunks).toString()),
					}),
				);
			},
		);
		req.on('error', reject);
		req.end(body ? JSON.stringify(body) : undefined);
	});
}
const info = await http(socket, '/info');
if (
	!Array.isArray(info.value.Labels) ||
	!info.value.Labels.includes('io.syscraft.integration=true')
)
	throw Error('Refusing Docker daemon without dedicated integration label');
const discovered = await http(socket, '/containers/json?all=true');
if (!Array.isArray(discovered.value) || discovered.value.length !== 0)
	throw Error('Refusing a non-empty Docker test daemon');
const directory = await mkdtemp(join(tmpdir(), 'syscraft-wordpress-')),
	agentSocket = join(directory, 'agent.sock'),
	token = randomBytes(32).toString('hex'),
	identity = 'isolated-real-engine',
	project = crypto.randomUUID();
const start = () =>
	spawn(resolve('../../target/debug/syscraft-agent'), [], {
		env: {
			...process.env,
			SYSCRAFT_AGENT_SOCKET: agentSocket,
			SYSCRAFT_AGENT_TOKEN: token,
			SYSCRAFT_AGENT_ID: identity,
			SYSCRAFT_AGENT_STATE: join(directory, 'state/operations.json'),
			SYSCRAFT_DOCKER_SOCKET: socket,
			SYSCRAFT_HOSTING_HTTP_PORT: '8091',
		},
		stdio: 'ignore',
	});
let agent = start();
async function ready() {
	for (let i = 0; i < 100; i++) {
		try {
			if ((await http(agentSocket, '/health')).status === 200) return;
		} catch {
			/* The test agent has not bound its socket yet. */
		}
		await new Promise((r) => setTimeout(r, 50));
	}
	throw Error('Test agent unavailable');
}
function operation(
	request: Record<string, unknown>,
	resource_id: string = crypto.randomUUID(),
	docker_id: string | null = null,
) {
	return {
		id: crypto.randomUUID(),
		resource_id,
		docker_id,
		project_id: project,
		server_identity: identity,
		request,
	};
}
async function dispatch(input: ReturnType<typeof operation>) {
	const body = JSON.stringify(input),
		expires = String(Math.floor(Date.now() / 1000) + 45),
		signature = createHmac('sha256', token)
			.update(`${expires}\n${identity}\n${body}`)
			.digest('hex');
	return await http(agentSocket, '/api/v1/docker/operations', input, {
		authorization: `Bearer ${token}`,
		'x-syscraft-expires': expires,
		'x-syscraft-capability': signature,
	});
}
async function run(input: ReturnType<typeof operation>) {
	for (let i = 0; i < 1200; i++) {
		const response = await dispatch(input);
		assert.equal(response.status, 200);
		if (response.value.status !== 'Running') return response.value;
		await new Promise((r) => setTimeout(r, 500));
	}
	throw Error('Operation did not finish');
}

async function dockerCommand(args: string[]) {
	const child = spawn('docker', ['--host', `unix://${socket}`, ...args], {
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	const chunks: Buffer[] = [];
	child.stdout.on('data', (c) => chunks.push(c));
	child.stderr.on('data', (c) => chunks.push(c));
	const code = await new Promise<number | null>((r) => child.once('exit', r));
	return { code, output: Buffer.concat(chunks).toString() };
}
const site = crypto.randomUUID();
const spec = {
	server_id: project,
	title: 'SysCraft integration',
	hostnames: ['syscraft-test.localhost'],
	runtime: {
		type: 'wordpress',
		version_policy: 'stable',
		php: {
			version: '8.4',
			memory_mib: 128,
			upload_mib: 64,
			execution_seconds: 60,
			opcache: true,
		},
		cpu_cores: 1,
		memory_mib: 512,
		restart_policy: 'unless-stopped',
	},
	secrets: {
		database_password: randomBytes(32).toString('hex'),
		admin_password: randomBytes(24).toString('hex'),
		admin_username: 'syscraft-test-admin',
		admin_email: 'owner@example.test',
		language: 'en_US',
		salts: Object.fromEntries(
			[
				'AUTH_KEY',
				'SECURE_AUTH_KEY',
				'LOGGED_IN_KEY',
				'NONCE_KEY',
				'AUTH_SALT',
				'SECURE_AUTH_SALT',
				'LOGGED_IN_SALT',
				'NONCE_SALT',
			].map((k) => [k, randomBytes(32).toString('hex')]),
		),
	},
	database_root_password: randomBytes(32).toString('hex'),
	command: 'deploy',
	wordpress_command: null as string | null,
	slug: null as string | null,
	purge_data: false,
	purge_database: false,
	acknowledge_no_backup: false,
};
function websiteOperation(overrides: Partial<typeof spec> = {}) {
	return {
		...operation({ action: 'website_operation', spec: { ...spec, ...overrides } }, site),
		project_id: site,
	};
}
async function successful(overrides: Partial<typeof spec> = {}) {
	const result = await run(websiteOperation(overrides));
	assert.equal(result.status, 'Succeeded', JSON.stringify(result));
	return result.result as Record<string, unknown>;
}
try {
	await ready();
	const absent = await http(agentSocket, `/api/v1/proxy/${project}`, undefined, {
		authorization: `Bearer ${token}`,
	});
	assert.equal(absent.value.installed, false);
	const installed = await run(
		operation(
			{
				action: 'proxy_operation',
				spec: {
					server_id: project,
					command: 'install',
					settings: { http_port: 8080, https_port: 8443, access_logs: false },
				},
			},
			String(absent.value.resource_id),
		),
	);
	assert.equal(installed.status, 'Succeeded', JSON.stringify(installed));
	const proxyImage = await http(socket, '/images/traefik:v3.7.15/json');
	assert.equal(proxyImage.status, 200);
	assert(
		['traefik:v3.7.15', proxyImage.value.Id].includes(
			(installed.result as Record<string, unknown>).image,
		),
		'Installed proxy must match the pinned image or its verified immutable ID',
	);
	process.stdout.write('Deploying isolated WordPress…\n');
	const observed = await successful();
	assert.equal(observed.status, 'running');
	assert.equal(
		observed.http_port,
		8080,
		'Use the installed proxy port instead of the development fallback',
	);
	assert(observed.volume_id);
	assert((observed.wordpress as { version: string }).version);
	let response = await fetch(process.env.SYSCRAFT_TEST_HOSTING_URL ?? 'http://127.0.0.1:18080', {
		headers: { host: 'syscraft-test.localhost:8080' },
		redirect: 'manual',
	});
	for (let i = 0; i < 30 && response.status !== 200; i++) {
		await new Promise((r) => setTimeout(r, 1000));
		response = await fetch(process.env.SYSCRAFT_TEST_HOSTING_URL ?? 'http://127.0.0.1:18080', {
			headers: { host: 'syscraft-test.localhost:8080' },
			redirect: 'manual',
		});
	}
	assert.equal(response.status, 200);
	assert((await response.text()).includes('SysCraft integration'));
	const proxyStatus = await http(agentSocket, `/api/v1/proxy/${project}`, undefined, {
		authorization: `Bearer ${token}`,
	});
	assert.equal(proxyStatus.status, 200);
	assert.equal(proxyStatus.value.observation, 'available', JSON.stringify(proxyStatus.value));
	assert.equal((proxyStatus.value.routers as unknown[]).length, 1);
	assert(proxyStatus.value.version);
	const proxyId = String(proxyStatus.value.resource_id);
	for (const command of ['stop', 'start', 'restart']) {
		const result = await run(
			operation(
				{
					action: 'proxy_operation',
					spec: { server_id: project, command, settings: null },
				},
				proxyId,
			),
		);
		assert.equal(result.status, 'Succeeded', JSON.stringify(result));
	}

	await successful({ command: 'wordpress', wordpress_command: 'core_check' });
	await successful({ command: 'wordpress', wordpress_command: 'plugin_activate', slug: 'hello' });
	await successful({
		command: 'wordpress',
		wordpress_command: 'plugin_deactivate',
		slug: 'hello',
	});
	await successful({
		command: 'wordpress',
		wordpress_command: 'plugin_update',
		slug: 'hello',
		acknowledge_no_backup: true,
	});
	await successful({ command: 'stop' });
	spec.runtime = { ...spec.runtime, php: { ...spec.runtime.php, execution_seconds: 90 } };
	const stoppedConfig = await successful({ command: 'configure', acknowledge_no_backup: true });
	assert.equal(
		stoppedConfig.status,
		'stopped',
		'Configuration must preserve the desired stopped state',
	);
	const restarted = await successful({ command: 'start' });
	assert.equal(restarted.volume_id, observed.volume_id);
	assert.equal(restarted.database_name, observed.database_name);
	const configured = await successful({
		command: 'configure',
		acknowledge_no_backup: true,
		runtime: { ...spec.runtime, php: { ...spec.runtime.php, memory_mib: 192, upload_mib: 96 } },
	});
	assert.equal(configured.volume_id, observed.volume_id);
	assert.notEqual(configured.container_id, observed.container_id);
	spec.runtime = {
		...spec.runtime,
		php: { ...spec.runtime.php, memory_mib: 192, upload_mib: 96 },
	};
	const ini = await dockerCommand([
		'exec',
		String(configured.container_id),
		'php',
		'-r',
		"echo ini_get('memory_limit');",
	]);
	assert.equal(ini.code, 0);
	assert.equal(ini.output, '192M');
	const other = crypto.randomUUID();
	const otherSpec = {
		...spec,
		hostnames: ['other-test.localhost'],
		secrets: { ...spec.secrets, database_password: randomBytes(32).toString('hex') },
	};
	const otherOperation = (command: string) => ({
		...operation({ action: 'website_operation', spec: { ...otherSpec, command } }, other),
		project_id: other,
	});

	const interrupted = otherOperation('deploy');
	let checkpoint = false;
	for (let i = 0; i < 200; i++) {
		const response = await dispatch(interrupted);
		assert.equal(response.status, 200);
		const result = response.value.result as { steps?: string[] } | null;
		if (
			response.value.status === 'Running' &&
			result?.steps?.includes('private_storage_network')
		) {
			checkpoint = true;
			break;
		}
		await new Promise((r) => setTimeout(r, 50));
	}
	assert(checkpoint, 'Reached a durable partial provisioning step');
	{
		const stopped = new Promise((r) => agent.once('exit', r));
		agent.kill('SIGTERM');
		await stopped;
		agent = start();
		await ready();
	}
	const otherCreated = await run(otherOperation('deploy'));

	assert.equal(otherCreated.status, 'Succeeded', JSON.stringify(otherCreated));
	const otherObserved = otherCreated.result as Record<string, unknown>;
	assert.notEqual(otherObserved.database_user, observed.database_user);
	assert.notEqual(otherObserved.database_name, observed.database_name);
	const denied = await dockerCommand([
		'exec',
		`syscraft-${other.replaceAll('-', '')}-cli`,
		'wp',
		'--path=/var/www/html',
		'--skip-plugins',
		'--skip-themes',
		'db',
		'query',
		`SELECT COUNT(*) FROM \`${String(observed.database_name)}\`.wp_options;`,
	]);
	assert.notEqual(denied.code, 0);
	assert.match(denied.output, /denied/i);
	assert.equal((await run(otherOperation('delete'))).status, 'Succeeded');

	await successful({
		command: 'wordpress',
		wordpress_command: 'info',
		runtime: { ...spec.runtime, php: { ...spec.runtime.php, memory_mib: 192, upload_mib: 96 } },
	});
	const deleted = await successful({ command: 'delete' });
	assert.equal(deleted.status, 'deleted');
	assert.equal(deleted.retained_data, true);
	assert.equal(deleted.retained_database, true);
	const remaining = await http(socket, '/containers/json?all=true');
	assert(Array.isArray(remaining.value));
	assert.equal(remaining.value.length, 2, 'Only shared database and proxy remain');
	const acmeServer = crypto.randomUUID();
	const acmePath = `/api/v1/proxy/${acmeServer}`;
	const acmeProxy = await http(agentSocket, acmePath, undefined, {
		authorization: `Bearer ${token}`,
	});
	assert.equal(acmeProxy.value.installed, false);
	const acmeResource = String(acmeProxy.value.resource_id);
	const acmeInstall = await run({
		...operation(
			{
				action: 'proxy_operation',
				spec: {
					server_id: acmeServer,
					command: 'install',
					settings: {
						http_port: 80,
						https_port: 443,
						access_logs: false,
						acme: { email: 'acme@example.test', environment: 'staging' },
					},
				},
			},
			acmeResource,
		),
		project_id: acmeServer,
	});
	assert.equal(acmeInstall.status, 'Succeeded', JSON.stringify(acmeInstall));
	const acmeObservation = proxyObservationSchema.parse(acmeInstall.result);
	assert.equal(acmeObservation.acme_environment, 'staging');
	assert(acmeObservation.docker_id);
	const acmeRestart = await run({
		...operation(
			{
				action: 'proxy_operation',
				spec: { server_id: acmeServer, command: 'restart', settings: null },
			},
			acmeResource,
		),
		project_id: acmeServer,
	});
	assert.equal(acmeRestart.status, 'Succeeded', JSON.stringify(acmeRestart));
	const restartedAcme = await http(agentSocket, acmePath, undefined, {
		authorization: `Bearer ${token}`,
	});
	assert.equal(restartedAcme.value.acme_environment, 'staging');
	assert.equal(restartedAcme.value.docker_id, acmeObservation.docker_id);
	process.stdout.write('Isolated WordPress hosting integration passed.\n');
} catch (error) {
	async function capture(args: string[]) {
		const child = spawn('docker', ['--host', `unix://${socket}`, ...args], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const chunks: Buffer[] = [];
		child.stdout.on('data', (c) => chunks.push(c));
		child.stderr.on('data', (c) => chunks.push(c));
		await new Promise((r) => child.once('exit', r));
		return Buffer.concat(chunks).toString();
	}
	process.stderr.write(await capture(['ps', '-a', '--format', '{{.Names}} {{.Status}}']));
	let output = await capture([
		'logs',
		'--tail',
		'30',
		`syscraft-${project.replaceAll('-', '')}-database`,
	]);

	output += await capture([
		'logs',
		'--tail',
		'30',
		`syscraft-${project.replaceAll('-', '')}-proxy`,
	]);

	for (const secret of [
		spec.database_root_password,
		spec.secrets.database_password,
		spec.secrets.admin_password,
		...Object.values(spec.secrets.salts),
	])
		output = output.replaceAll(secret, '[REDACTED]');
	process.stderr.write(output.slice(-12000));
	throw error;
} finally {
	const stopped = new Promise((r) => agent.once('exit', r));
	agent.kill('SIGTERM');
	await stopped;
	await rm(directory, { recursive: true, force: true });
}
