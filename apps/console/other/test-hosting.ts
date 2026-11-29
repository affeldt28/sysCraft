import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { proxyObservationSchema } from '@syscraft/api-contract';
import { verifyAcme } from './test-acme';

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
	const otherOperation = (
		command: string,
		domainChange?: {
			action: string;
			hostname: string;
			target_website_id?: string;
			permanent?: boolean;
		},
	) => ({
		...operation(
			{
				action: 'website_operation',
				spec: { ...otherSpec, command, domain_change: domainChange },
			},
			other,
		),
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
	const crossAlias = 'cross-site-alias.localhost';
	assert.equal(
		(await run(otherOperation('domain', { action: 'add', hostname: crossAlias }))).status,
		'Succeeded',
	);
	otherSpec.hostnames.push(crossAlias);
	assert.equal(
		(
			await run(
				otherOperation('domain', {
					action: 'set_cross_site_redirect',
					hostname: crossAlias,
					target_website_id: site,
					permanent: false,
				}),
			)
		).status,
		'Succeeded',
	);
	const crossRedirect = await fetch(
		new URL(
			'/cross-site?q=1',
			process.env.SYSCRAFT_TEST_HOSTING_URL ?? 'http://127.0.0.1:18080',
		),
		{
			headers: { host: `${crossAlias}:8080` },
			redirect: 'manual',
		},
	);
	assert.equal(crossRedirect.status, 302);
	assert.equal(
		crossRedirect.headers.get('location'),
		'http://syscraft-test.localhost:8080/cross-site?q=1',
	);
	assert.equal((await run(websiteOperation({ command: 'delete' }))).status, 'Failed');
	assert.equal(
		(await run(otherOperation('domain', { action: 'clear_redirect', hostname: crossAlias })))
			.status,
		'Succeeded',
	);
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
					},
				},
			},
			acmeResource,
		),
		project_id: acmeServer,
	});
	assert.equal(acmeInstall.status, 'Succeeded', JSON.stringify(acmeInstall));
	const tlsSite = crypto.randomUUID();
	const tlsHostname = 'syscraft-cutover.example.org';
	const tlsSpec = { ...spec, server_id: acmeServer, hostnames: [tlsHostname] };
	const tlsOperation = (command: string, action?: string) =>
		run({
			...operation(
				{
					action: 'website_operation',
					spec: {
						...tlsSpec,
						command,
						...(action ? { domain_change: { action, hostname: tlsHostname } } : {}),
					},
				},
				tlsSite,
			),
			project_id: tlsSite,
		});
	const provisioned = await tlsOperation('deploy');
	assert.equal(provisioned.status, 'Succeeded', JSON.stringify(provisioned));
	const { container_id: wordpressId } = (
		await import('@syscraft/api-contract')
	).websiteObservationSchema.parse(provisioned.result);
	assert(wordpressId);
	const invalidMigration = await run({
		...operation(
			{
				action: 'proxy_operation',
				spec: {
					server_id: acmeServer,
					command: 'migrate',
					settings: { http_port: 8181, https_port: 443, access_logs: false },
				},
			},
			acmeResource,
		),
		project_id: acmeServer,
	});
	assert.equal(invalidMigration.status, 'Failed', JSON.stringify(invalidMigration));
	const unchanged = await http(agentSocket, acmePath, undefined, {
		authorization: `Bearer ${token}`,
	});
	assert.equal(unchanged.value.status, 'running');
	assert.equal(
		unchanged.value.docker_id,
		proxyObservationSchema.parse(acmeInstall.result).docker_id,
	);
	assert(
		(unchanged.value.routers as { name: string; status: string }[]).some(
			({ name, status }) => name === `site-${tlsSite}@file` && status === 'enabled',
		),
	);
	const migrated = await run({
		...operation(
			{
				action: 'proxy_operation',
				spec: {
					server_id: acmeServer,
					command: 'migrate',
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
	assert.equal(migrated.status, 'Succeeded', JSON.stringify(migrated));
	const acmeObservation = proxyObservationSchema.parse(migrated.result);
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

	assert.notEqual(
		acmeObservation.docker_id,
		proxyObservationSchema.parse(acmeInstall.result).docker_id,
	);

	const certificate = join(directory, 'cutover.crt');
	const key = join(directory, 'cutover.key');
	const certificateConfig = join(directory, 'test-certificate.yaml');
	const createdCertificate = spawnSync('openssl', [
		'req',
		'-x509',
		'-newkey',
		'rsa:2048',
		'-nodes',
		'-days',
		'2',
		'-subj',
		`/CN=${tlsHostname}`,
		'-addext',
		`subjectAltName=DNS:${tlsHostname}`,
		'-keyout',
		key,
		'-out',
		certificate,
	]);
	assert.equal(createdCertificate.status, 0, 'Generate the disposable TLS certificate');
	const fixtureProxy = acmeObservation.docker_id;
	const certPath = '/var/lib/traefik/syscraft-test-cutover.crt';
	const keyPath = '/var/lib/traefik/syscraft-test-cutover.key';
	await writeFile(
		certificateConfig,
		JSON.stringify({ tls: { certificates: [{ certFile: certPath, keyFile: keyPath }] } }),
	);
	async function fixtureDocker(args: string[]) {
		const result = await dockerCommand(args);
		assert.equal(result.code, 0, result.output);
		return result.output;
	}
	await fixtureDocker(['cp', certificate, `${fixtureProxy}:${certPath}`]);
	await fixtureDocker(['cp', key, `${fixtureProxy}:${keyPath}`]);
	await fixtureDocker([
		'cp',
		certificateConfig,
		`${fixtureProxy}:/etc/traefik/dynamic/test-certificate.yaml`,
	]);
	await new Promise((resolve) => setTimeout(resolve, 3000));
	const routed = await tlsOperation('domain', 'request_certificate');
	assert.equal(routed.status, 'Succeeded', JSON.stringify(routed));
	const observeCutover = async () => {
		const result = await http(agentSocket, `/api/v1/websites/${tlsSite}`, undefined, {
			authorization: `Bearer ${token}`,
		});
		assert.equal(result.status, 200);
		return result.value.primary_https;
	};
	const untrusted = await tlsOperation('domain', 'use_https');
	assert.equal(untrusted.status, 'Failed', JSON.stringify(untrusted));
	assert.equal(await observeCutover(), false);
	await fixtureDocker([
		'cp',
		certificate,
		`${wordpressId}:/usr/local/share/ca-certificates/syscraft-test-cutover.crt`,
	]);
	await fixtureDocker(['exec', wordpressId, 'update-ca-certificates']);
	const secured = await tlsOperation('domain', 'use_https');
	assert.equal(secured.status, 'Succeeded', JSON.stringify(secured));
	assert.equal(await observeCutover(), true);
	const proxyName = `syscraft-${acmeServer.replaceAll('-', '')}-proxy`;
	const redirect = await fixtureDocker([
		'exec',
		wordpressId,
		'php',
		'-r',
		`$ctx=stream_context_create(['http'=>['header'=>'Host: ${tlsHostname}','follow_location'=>0,'ignore_errors'=>true]]);file_get_contents('http://${proxyName}:8080/?tls=cutover',false,$ctx);echo implode("\n",$http_response_header);`,
	]);
	assert.match(redirect, /^HTTP\/\S+ 302 /);
	assert.match(redirect, /location: https:\/\/syscraft-cutover\.example\.org\/\?tls=cutover/im);
	const reverted = await tlsOperation('domain', 'use_http');
	assert.equal(reverted.status, 'Succeeded', JSON.stringify(reverted));
	assert.equal(await observeCutover(), false);
	process.stdout.write('Trusted WordPress HTTPS cutover and HTTP rollback passed.\n');
	await fixtureDocker(['exec', fixtureProxy, 'rm', '/etc/traefik/dynamic/test-certificate.yaml']);
	await verifyAcme(fixtureDocker, directory, fixtureProxy, wordpressId, tlsHostname);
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
