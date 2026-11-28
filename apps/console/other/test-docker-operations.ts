import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mutationFixture } from './docker-mutation-fixture';

const directory = await mkdtemp(join(tmpdir(), 'syscraft-mutations-')),
	token = randomBytes(32).toString('hex'),
	fixture = mutationFixture(),
	socket = join(directory, 'agent.sock'),
	identity = 'isolated-mutations';
await new Promise<void>((r) => fixture.server.listen(join(directory, 'docker.sock'), r));
const start = () =>
	spawn(resolve('../../target/debug/syscraft-agent'), [], {
		env: {
			...process.env,
			SYSCRAFT_AGENT_SOCKET: socket,
			SYSCRAFT_AGENT_ID: identity,
			SYSCRAFT_AGENT_TOKEN: token,
			SYSCRAFT_DOCKER_SOCKET: join(directory, 'docker.sock'),
		},
		stdio: 'ignore',
	});
let agent = start();
async function send(path: string, body?: unknown, signed = true) {
	const value = body ? JSON.stringify(body) : undefined,
		expires = String(Math.floor(Date.now() / 1000) + 45),
		signature = value
			? createHmac('sha256', token).update(`${expires}\n${identity}\n${value}`).digest('hex')
			: '';
	return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
		const req = request(
			{
				socketPath: socket,
				path,
				method: value ? 'POST' : 'GET',
				headers: {
					authorization: `Bearer ${token}`,
					...(value
						? {
								'content-type': 'application/json',
								'x-syscraft-expires': expires,
								'x-syscraft-capability': signed ? signature : '0'.repeat(64),
							}
						: {}),
				},
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c) => chunks.push(c));
				res.on('end', () =>
					resolve({
						status: res.statusCode!,
						body: JSON.parse(Buffer.concat(chunks).toString()),
					}),
				);
			},
		);
		req.on('error', reject);
		req.end(value);
	});
}
async function ready() {
	for (let i = 0; i < 100; i++) {
		try {
			if ((await send('/health')).status === 200) return;
		} catch {
			/* Agent socket is not ready yet. */
		}
		await new Promise((r) => setTimeout(r, 50));
	}
	throw Error('Agent failed to start');
}
const project = crypto.randomUUID();
function op(
	action: Record<string, unknown>,
	resourceId = crypto.randomUUID(),
	dockerId: string | null = null,
) {
	return {
		id: crypto.randomUUID(),
		resource_id: resourceId,
		project_id: project,
		server_identity: identity,
		docker_id: dockerId,
		request: action,
	};
}
async function run(input: ReturnType<typeof op>) {
	for (let i = 0; i < 200; i++) {
		const result = await send('/api/v1/docker/operations', input);
		assert.equal(result.status, 200, JSON.stringify(result.body));
		if (result.body.status !== 'Running') return result.body;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw Error('Operation timed out');
}
try {
	await ready();
	const config = {
		name: 'isolated-app',
		image: 'test/app:1',
		command: [],
		environment: { PASSWORD: 'private-value' },
		ports: [],
		mounts: [],
		networks: [],
		restart_policy: 'no',
		limits: { nano_cpus: 1e9, memory_bytes: 128 * 1024 * 1024 },
		healthcheck: [],
		labels: {},
	};
	assert.equal(
		(await send('/api/v1/docker/operations', op({ action: 'container_create', config }), false))
			.status,
		403,
	);
	const create = op({ action: 'container_create', config }),
		created = await run(create);
	assert.equal(created.status, 'Succeeded', JSON.stringify(created));
	const dockerId = String(created.docker_id);
	assert.equal(fixture.containers.size, 2);
	assert.equal((await run(create)).status, 'Succeeded');
	assert.equal(fixture.containers.size, 2);
	assert.equal(
		(
			await send('/api/v1/docker/operations', {
				...create,
				request: { action: 'container_stop' },
			})
		).status,
		409,
	);
	for (const action of [
		'container_stop',
		'container_start',
		'container_restart',
		'container_resources',
	]) {
		const result = await run(
			op(
				{
					action,
					...(action === 'container_resources'
						? { limits: { nano_cpus: 2e9, memory_bytes: 256 * 1024 * 1024 } }
						: {}),
				},
				create.resource_id,
				dockerId,
			),
		);
		assert.equal(result.status, 'Succeeded', JSON.stringify(result));
	}

	const managed = fixture.containers.get(dockerId)!;
	const originalLabels = managed.Config.Labels;
	managed.Config.Labels = {
		'io.syscraft.managed': 'true',
		'io.syscraft.resource-id': crypto.randomUUID(),
		'io.syscraft.project-id': project,
	};
	assert.equal(
		(await run(op({ action: 'container_stop' }, create.resource_id, dockerId))).status,
		'Failed',
	);
	assert.equal(managed.State.Running, true);
	managed.Config.Labels = originalLabels;
	const foreign = await run(
		op({ action: 'container_stop' }, crypto.randomUUID(), fixture.external),
	);
	assert.equal(foreign.status, 'Failed');
	assert.equal(fixture.containers.get(fixture.external)?.State.Running, true);
	await run(op({ action: 'container_stop' }, create.resource_id, dockerId));
	assert.equal(
		(await run(op({ action: 'container_delete' }, create.resource_id, dockerId))).status,
		'Succeeded',
	);
	assert.equal(fixture.containers.size, 1);
	const volume = op({ action: 'volume_create', name: 'isolated-data' }),
		vol = await run(volume);
	assert.equal(vol.status, 'Succeeded');
	const network = op({ action: 'network_create', name: 'isolated-network' }),
		net = await run(network);
	assert.equal(net.status, 'Succeeded');

	const attached = op({
		action: 'container_create',
		config: {
			...config,
			name: 'storage-app',
			mounts: [{ resource_id: volume.resource_id, destination: '/data', read_only: false }],
		},
	});
	const attachment = await run(attached);
	assert.equal(attachment.status, 'Succeeded', JSON.stringify(attachment));
	assert.equal(
		(await run(op({ action: 'volume_delete' }, volume.resource_id, String(vol.docker_id))))
			.status,
		'Failed',
	);
	await run(op({ action: 'container_stop' }, attached.resource_id, String(attachment.docker_id)));
	assert.equal(
		(
			await run(
				op(
					{ action: 'network_connect', container_resource_id: attached.resource_id },
					network.resource_id,
					String(net.docker_id),
				),
			)
		).status,
		'Succeeded',
	);
	assert.equal(
		(
			await run(
				op(
					{ action: 'network_disconnect', container_resource_id: attached.resource_id },
					network.resource_id,
					String(net.docker_id),
				),
			)
		).status,
		'Succeeded',
	);
	await run(op({ action: 'container_stop' }, attached.resource_id, String(attachment.docker_id)));
	await run(
		op({ action: 'container_delete' }, attached.resource_id, String(attachment.docker_id)),
	);
	assert.equal(
		(await run(op({ action: 'volume_delete' }, volume.resource_id, String(vol.docker_id))))
			.status,
		'Succeeded',
	);
	assert.equal(
		(await run(op({ action: 'network_delete' }, network.resource_id, String(net.docker_id))))
			.status,
		'Succeeded',
	);
	assert.equal(
		(await run(op({ action: 'image_pull', reference: 'test/other:1', credential_ref: null })))
			.status,
		'Succeeded',
	);
	assert.equal(
		(await run(op({ action: 'image_pull', reference: 'fail/missing:1', credential_ref: null })))
			.status,
		'Failed',
	);
	const exit = new Promise((r) => agent.once('exit', r));
	agent.kill('SIGTERM');
	await exit;
	agent = start();
	await ready();
	assert.equal((await run(create)).status, 'Succeeded');
	assert.equal(fixture.containers.size, 1);

	fixture.controls.pauseStart = true;
	const interrupted = op({
		action: 'container_create',
		config: { ...config, name: 'interrupted-app' },
	});
	const queued = await send('/api/v1/docker/operations', interrupted);
	assert.equal(queued.body.status, 'Running');
	for (let i = 0; i < 100; i++) {
		if (
			[...fixture.containers.values()].some(
				(c) => c.Name === '/interrupted-app' && c.State.Running,
			)
		)
			break;
		await new Promise((r) => setTimeout(r, 20));
	}
	const crashed = new Promise((r) => agent.once('exit', r));
	agent.kill('SIGKILL');
	await crashed;
	fixture.controls.pauseStart = false;
	agent = start();
	await ready();
	const recovered = await run(interrupted);
	assert.equal(recovered.status, 'Succeeded', JSON.stringify(recovered));
	assert.equal(fixture.containers.size, 2);
	await run(
		op({ action: 'container_stop' }, interrupted.resource_id, String(recovered.docker_id)),
	);
	await run(
		op({ action: 'container_delete' }, interrupted.resource_id, String(recovered.docker_id)),
	);

	fixture.controls.failStart = true;
	const failedInput = op({
		action: 'container_create',
		config: { ...config, name: 'failed-deployment' },
	});
	const failed = await run(failedInput);
	assert.equal(failed.status, 'Failed');
	assert.equal(failed.manual_intervention, true);
	assert(failed.docker_id);
	assert(fixture.containers.has(String(failed.docker_id)));
	fixture.controls.failStart = false;
	fixture.containers.get(String(failed.docker_id))!.State.Running = true;
	assert.equal((await run(failedInput)).status, 'Succeeded');
	process.stdout.write(
		'Isolated Engine fixture: signed authorization, deployment, lifecycle, limits, deletion, ownership, idempotency, image/volume/network operations and restart persistence passed.\n',
	);
} finally {
	const exit = new Promise((r) => agent.once('exit', r));
	agent.kill('SIGTERM');
	await exit;
	await new Promise<void>((r) => fixture.server.close(() => r()));
	await rm(directory, { recursive: true, force: true });
}
