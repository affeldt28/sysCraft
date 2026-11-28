import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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
const directory = await mkdtemp(join(tmpdir(), 'syscraft-real-engine-')),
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
	resource_id = crypto.randomUUID(),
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
async function run(input: ReturnType<typeof operation>) {
	for (let i = 0; i < 400; i++) {
		const body = JSON.stringify(input),
			expires = String(Math.floor(Date.now() / 1000) + 45),
			signature = createHmac('sha256', token)
				.update(`${expires}\n${identity}\n${body}`)
				.digest('hex');
		const response = await http(agentSocket, '/api/v1/docker/operations', input, {
			authorization: `Bearer ${token}`,
			'x-syscraft-expires': expires,
			'x-syscraft-capability': signature,
		});
		assert.equal(response.status, 200);
		if (response.value.status !== 'Running') return response.value;
		await new Promise((r) => setTimeout(r, 500));
	}
	throw Error('Operation did not finish');
}
try {
	await ready();
	const image = operation({
			action: 'image_pull',
			reference: 'busybox:1.37',
			credential_ref: null,
		}),
		pulled = await run(image);
	assert.equal(pulled.status, 'Succeeded', JSON.stringify(pulled));
	const volume = operation({ action: 'volume_create', name: 'syscraft-isolated-data' }),
		vol = await run(volume);
	assert.equal(vol.status, 'Succeeded');
	const network = operation({ action: 'network_create', name: 'syscraft-isolated-network' }),
		net = await run(network);
	assert.equal(net.status, 'Succeeded');
	const container = operation({
			action: 'container_create',
			config: {
				name: 'syscraft-isolated-app',
				image: 'busybox:1.37',
				command: ['sleep', '3600'],
				environment: { PASSWORD: 'test-redaction' },
				ports: [],
				mounts: [
					{ resource_id: volume.resource_id, destination: '/data', read_only: false },
				],
				networks: [network.resource_id],
				restart_policy: 'no',
				limits: { nano_cpus: 1e9, memory_bytes: 64 * 1024 * 1024 },
				healthcheck: [],
				labels: {},
			},
		}),
		created = await run(container);
	assert.equal(created.status, 'Succeeded', JSON.stringify(created));
	assert.equal((await run(container)).docker_id, created.docker_id);
	const used = await run(
		operation({ action: 'volume_delete' }, volume.resource_id, String(vol.docker_id)),
	);
	assert.equal(used.status, 'Failed');
	for (const action of ['container_stop', 'container_start', 'container_restart'])
		assert.equal(
			(await run(operation({ action }, container.resource_id, String(created.docker_id))))
				.status,
			'Succeeded',
		);
	assert.equal(
		(
			await run(
				operation(
					{
						action: 'container_resources',
						limits: { nano_cpus: 500000000, memory_bytes: 96 * 1024 * 1024 },
					},
					container.resource_id,
					String(created.docker_id),
				),
			)
		).status,
		'Succeeded',
	);
	const detail = await http(
		agentSocket,
		`/api/v1/docker/containers/${created.docker_id}`,
		undefined,
		{ authorization: `Bearer ${token}` },
	);
	assert(!JSON.stringify(detail.value).includes('test-redaction'));
	const stopped = new Promise((r) => agent.once('exit', r));
	agent.kill('SIGTERM');
	await stopped;
	agent = start();
	await ready();
	assert.equal((await run(container)).status, 'Succeeded');
	await run(
		operation({ action: 'container_stop' }, container.resource_id, String(created.docker_id)),
	);
	assert.equal(
		(
			await run(
				operation(
					{ action: 'container_delete' },
					container.resource_id,
					String(created.docker_id),
				),
			)
		).status,
		'Succeeded',
	);
	assert.equal(
		(
			await run(
				operation({ action: 'volume_delete' }, volume.resource_id, String(vol.docker_id)),
			)
		).status,
		'Succeeded',
	);
	assert.equal(
		(
			await run(
				operation({ action: 'network_delete' }, network.resource_id, String(net.docker_id)),
			)
		).status,
		'Succeeded',
	);
	assert.equal(
		(
			await run(
				operation({ action: 'image_delete' }, image.resource_id, String(pulled.docker_id)),
			)
		).status,
		'Succeeded',
	);
	process.stdout.write('Dedicated Docker Engine integration passed.\n');
} finally {
	const stopped = new Promise((r) => agent.once('exit', r));
	agent.kill('SIGTERM');
	await stopped;
	await rm(directory, { recursive: true, force: true });
}
