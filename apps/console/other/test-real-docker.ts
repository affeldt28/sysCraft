import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	realpath,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises';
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
const start = (volumeRoot?: string, restic = process.env.SYSCRAFT_RESTIC_BIN) =>
	spawn(resolve('../../target/debug/syscraft-agent'), [], {
		env: {
			...process.env,
			SYSCRAFT_AGENT_SOCKET: agentSocket,
			SYSCRAFT_AGENT_TOKEN: token,
			SYSCRAFT_AGENT_ID: identity,
			SYSCRAFT_AGENT_STATE: join(directory, 'state/operations.json'),
			SYSCRAFT_BACKUP_ROOT: join(directory, 'backups'),
			SYSCRAFT_DOCKER_SOCKET: socket,
			SYSCRAFT_VOLUME_ROOT: volumeRoot,
			SYSCRAFT_RESTIC_BIN: restic,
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
async function submit(input: ReturnType<typeof operation>) {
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
	return response.value;
}
async function run(input: ReturnType<typeof operation>) {
	for (let i = 0; i < 400; i++) {
		const receipt = await submit(input);
		if (receipt.status !== 'Running') return receipt;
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
				command: [
					'sh',
					'-c',
					`trap 'if [ -f /tmp/arm-stop ]; then rm /tmp/arm-stop; touch /tmp/quiescing; sleep 3; fi; exit 0' TERM
while true; do sleep 1 & wait; done`,
				],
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

	if (process.env.SYSCRAFT_RESTIC_BIN) {
		async function fixture(args: string[]) {
			const child = spawn('docker', ['--host', `unix://${socket}`, ...args], {
				stdio: ['ignore', 'pipe', 'pipe'],
			});
			const parts: Buffer[] = [];
			child.stdout.on('data', (part) => parts.push(part));
			child.stderr.on('data', (part) => parts.push(part));
			const code = await new Promise((done) => child.once('exit', done));
			const output = Buffer.concat(parts).toString();
			assert.equal(code, 0, output);
			return output;
		}
		await fixture(['pull', 'busybox:1.37.0']);
		await fixture([
			'run',
			'--rm',
			'--network',
			'none',
			'--mount',
			`type=volume,src=${vol.docker_id},dst=/data`,
			'busybox:1.37',
			'sh',
			'-ec',
			'printf proof > /data/proof.txt && chown 123:456 /data/proof.txt && chmod 640 /data/proof.txt',
		]);
		const repository = {
			id: crypto.randomUUID(),
			destination: { type: 'local' },
			password: randomBytes(32).toString('hex'),
			access_key: null,
			secret_key: null,
		};
		const policy = crypto.randomUUID();
		function backupOperation(request: Record<string, unknown>, downloadKiB = 0) {
			return {
				...operation(
					{
						action: 'backup_operation',
						spec: {
							repository,
							request,
							limits: {
								timeout_seconds: 120,
								temporary_bytes: 10485760,
								upload_kib: 0,
								download_kib: downloadKiB,
							},
						},
					},
					repository.id,
				),
				project_id: repository.id,
			};
		}
		async function backup(request: Record<string, unknown>) {
			const result = await run(backupOperation(request));
			assert.equal(result.status, 'Succeeded', JSON.stringify(result));
			return result.result as {
				snapshot: { id: string };
				verified_files: number;
				restored_docker_id: string;
				restored_resource_id: string;
				rollback_volume?: string;
			};
		}
		await backup({ command: 'initialize' });
		const interrupted = backupOperation({
			command: 'backup',
			source: { type: 'volume', volume_id: volume.resource_id },
			policy_id: policy,
			run_id: crypto.randomUUID(),
			consistency: 'offline',
		});
		const writer = String(created.docker_id);
		await fixture(['exec', writer, 'touch', '/tmp/arm-stop']);
		assert.equal((await submit(interrupted)).status, 'Running');
		let stopping = false;
		for (let attempt = 0; attempt < 40 && !stopping; attempt++) {
			stopping =
				(
					await fixture([
						'exec',
						writer,
						'sh',
						'-c',
						'[ ! -f /tmp/quiescing ] || echo yes',
					])
				).trim() === 'yes';
			if (!stopping) await new Promise((resolve) => setTimeout(resolve, 50));
		}
		assert(stopping, 'The agent did not quiesce the test writer');
		const crashed = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGKILL');
		await crashed;
		agent = start();
		await ready();
		assert.equal((await submit(interrupted)).status, 'Running');
		const recovered = await run(interrupted);
		assert.equal(recovered.status, 'Failed', JSON.stringify(recovered));
		assert.equal(recovered.code, 'backup_interrupted_cleaned');
		assert.equal(recovered.manual_intervention, false);
		assert.deepEqual(await readdir(join(directory, 'backups', 'workspaces')), []);
		assert.equal(
			(await fixture(['inspect', '--format', '{{.State.Running}}', writer])).trim(),
			'true',
		);
		process.stdout.write(
			'Recovered a volume writer after killing the agent during offline capture.\n',
		);
		const saved = await backup({
			command: 'backup',
			source: { type: 'volume', volume_id: volume.resource_id },
			policy_id: policy,
			run_id: crypto.randomUUID(),
			consistency: 'offline',
		});
		const retentionPolicy = crypto.randomUUID();
		const retention = { last: 1, hourly: 0, daily: 0, weekly: 0, monthly: 0, yearly: 0 };
		const retain = async () =>
			backup({
				command: 'backup',
				source: { type: 'volume', volume_id: volume.resource_id },
				policy_id: retentionPolicy,
				run_id: crypto.randomUUID(),
				consistency: 'best_effort',
			});
		const forgotten = await retain();
		const retained = await retain();
		const review = {
			resource_id: volume.resource_id,
			policy_id: retentionPolicy,
			retention,
		};
		const preview = await run(backupOperation({ command: 'retention_preview', ...review }));
		assert.equal(preview.status, 'Succeeded', JSON.stringify(preview));
		assert.deepEqual((preview.result as { preview: string[] }).preview, [
			forgotten.snapshot.id,
		]);
		const wrapper = join(directory, 'restic-retention-fixture');
		const checkpoint = join(directory, 'restic-forget-completed');
		const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
		const restic = shellQuote(process.env.SYSCRAFT_RESTIC_BIN);
		await writeFile(
			wrapper,
			[
				'#!/bin/sh',
				'if [ "${5:-}" = forget ] && [ "${6:-}" = -- ]; then',
				`  ${restic} "$@" || exit "$?"`,
				`  : > ${shellQuote(checkpoint)}`,
				'  kill -STOP "$$"',
				'  exit 1',
				'fi',
				`exec ${restic} "$@"`,
				'',
			].join('\n'),
			{ mode: 0o700 },
		);
		const graceful = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGTERM');
		await graceful;
		agent = start(undefined, wrapper);
		await ready();
		const application = backupOperation({
			command: 'retention_apply',
			...review,
			approved: [forgotten.snapshot.id],
		});
		assert.equal((await submit(application)).status, 'Running');
		let forgot = false;
		for (let attempt = 0; attempt < 200 && !forgot; attempt++) {
			forgot = await stat(checkpoint).then(
				() => true,
				() => false,
			);
			if (!forgot) await new Promise((resolve) => setTimeout(resolve, 50));
		}
		assert(forgot, 'Restic did not reach the post-forget checkpoint');
		const killed = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGKILL');
		await killed;
		agent = start();
		await ready();
		const reconciled = await run(application);
		assert.equal(reconciled.status, 'Succeeded', JSON.stringify(reconciled));
		assert.deepEqual(reconciled.result, {
			removed: [forgotten.snapshot.id],
			verification: 'repository_checked',
			full_data: false,
		});
		await backup({
			command: 'verify_files',
			snapshot_id: retained.snapshot.id,
			resource_id: volume.resource_id,
			policy_id: retentionPolicy,
			resource_type: 'volume',
		});
		process.stdout.write(
			'Recovered retention after killing the agent at the Restic commit boundary.\n',
		);
		// Keep the real Restic child running long enough to terminate the agent
		// while it is downloading an actual snapshot.
		const resticPolicy = crypto.randomUUID();
		await fixture([
			'exec',
			writer,
			'dd',
			'if=/dev/urandom',
			'of=/data/transfer-proof',
			'bs=1048576',
			'count=2',
		]);
		const large = await backup({
			command: 'backup',
			source: { type: 'volume', volume_id: volume.resource_id },
			policy_id: resticPolicy,
			run_id: crypto.randomUUID(),
			consistency: 'best_effort',
		});
		await fixture(['exec', writer, 'rm', '/data/transfer-proof']);
		const resticPid = join(directory, 'restic-child.pid');
		await writeFile(
			wrapper,
			[
				'#!/bin/sh',
				`if [ "$5" = restore ]; then printf '%s' "$$" > ${shellQuote(resticPid)}; fi`,
				`exec ${restic} "$@"`,
				'',
			].join('\n'),
		);
		const beforeDownload = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGTERM');
		await beforeDownload;
		agent = start(undefined, wrapper);
		await ready();
		const verifyDownload = {
			command: 'verify_files',
			snapshot_id: large.snapshot.id,
			resource_id: volume.resource_id,
			policy_id: resticPolicy,
			resource_type: 'volume',
		};
		const download = backupOperation(verifyDownload, 32);
		assert.equal((await submit(download)).status, 'Running');
		const executable = await realpath(process.env.SYSCRAFT_RESTIC_BIN);
		let runningRestic = false;
		for (let attempt = 0; attempt < 200 && !runningRestic; attempt++) {
			const pid = await readFile(resticPid, 'utf8').catch(() => '');
			runningRestic =
				/^\d+$/.test(pid) &&
				(await readlink(`/proc/${pid}/exe`).catch(() => '')) === executable;
			if (!runningRestic) await new Promise((resolve) => setTimeout(resolve, 50));
		}
		assert(runningRestic, 'The fixture did not observe a live Restic download');
		const duringDownload = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGKILL');
		await duringDownload;
		agent = start();
		await ready();
		const recoveredDownload = await run(download);
		assert.equal(recoveredDownload.status, 'Failed', JSON.stringify(recoveredDownload));
		assert.equal(recoveredDownload.code, 'backup_interrupted_cleaned');
		assert.equal(recoveredDownload.manual_intervention, false);
		assert.deepEqual(await readdir(join(directory, 'backups', 'workspaces')), []);
		await backup(verifyDownload);
		process.stdout.write(
			'Recovered an interrupted live Restic download and verified the snapshot again.\n',
		);
		const testRestore = backupOperation({
			command: 'test_volume',
			snapshot_id: saved.snapshot.id,
			resource_id: volume.resource_id,
			policy_id: policy,
		});
		const tested = await run(testRestore);
		assert.equal(tested.status, 'Succeeded', JSON.stringify(tested));
		assert.deepEqual(tested.result, { verification: 'restore_tested', verified_files: 1 });
		const terminated = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGKILL');
		await terminated;
		agent = start();
		await ready();
		assert.deepEqual(await run(testRestore), tested);
		assert.deepEqual(await readdir(join(directory, 'backups', 'workspaces')), []);
		assert.equal(
			(await fixture(['ps', '-aq', '--filter', 'label=syscraft.backup-helper'])).trim(),
			'',
		);
		const newVolume = backupOperation({
			command: 'restore_volume',
			snapshot_id: saved.snapshot.id,
			resource_id: volume.resource_id,
			policy_id: policy,
			name: 'syscraft-isolated-restored',
		});
		const restored = await run(newVolume);
		assert.equal(restored.status, 'Succeeded', JSON.stringify(restored));
		const result = restored.result as { verified_files: number; restored_docker_id: string };
		assert.equal(result.verified_files, 1);
		assert.equal(
			(
				await fixture([
					'inspect',
					'--format',
					'{{.State.Running}}',
					String(created.docker_id),
				])
			).trim(),
			'true',
		);
		const read = await fixture([
			'run',
			'--rm',
			'--network',
			'none',
			'--mount',
			`type=volume,src=${result.restored_docker_id},dst=/restored,readonly`,
			'busybox:1.37',
			'sh',
			'-ec',
			'cat /restored/proof.txt; stat -c " %a %u %g" /restored/proof.txt',
		]);
		assert.equal(read.trim(), 'proof 640 123 456');
		const restoreStopped = new Promise((resolve) => agent.once('exit', resolve));
		agent.kill('SIGTERM');
		await restoreStopped;
		const journalPath = join(directory, 'state', 'operations.json');
		// Replay the persisted extraction checkpoint using this disposable restore target.
		const journal = JSON.parse(await readFile(journalPath, 'utf8'));
		Object.assign(journal.operations[newVolume.id], {
			status: 'Running',
			progress: 60,
			result: { steps: ['creating_restore_volume', 'extracting_volume_archive'] },
		});
		await writeFile(journalPath, JSON.stringify(journal));
		agent = start();
		await ready();
		const attached = (
			await fixture([
				'create',
				'--network',
				'none',
				'--mount',
				`type=volume,src=${result.restored_docker_id},dst=/restored,readonly`,
				'busybox:1.37',
				'true',
			])
		).trim();
		const blocked = await run(newVolume);
		assert.equal(blocked.status, 'Interrupted', JSON.stringify(blocked));
		assert.equal(blocked.manual_intervention, true);
		await fixture(['volume', 'inspect', result.restored_docker_id]);
		await fixture(['rm', attached]);
		const cleaned = await run(newVolume);
		assert.equal(cleaned.code, 'backup_interrupted_cleaned', JSON.stringify(cleaned));
		assert.equal(cleaned.manual_intervention, false);
		const volumes = (await fixture(['volume', 'ls', '--format', '{{.Name}}'])).split('\n');
		assert(!volumes.includes(result.restored_docker_id));
		assert(volumes.includes('syscraft-isolated-data'));
		const volumeRoot = process.env.SYSCRAFT_TEST_BIND_VOLUME_ROOT;
		if (volumeRoot) {
			assert(volumeRoot.startsWith('/tmp/syscraft-docker-test.'));
			await mkdir(volumeRoot);
			const exited = new Promise((resolve) => agent.once('exit', resolve));
			agent.kill('SIGTERM');
			await exited;
			agent = start(volumeRoot);
			await ready();
			const target = operation({
				action: 'volume_create',
				name: 'syscraft-isolated-overwrite',
			});
			const readyTarget = await run(target);
			assert.equal(readyTarget.status, 'Succeeded', JSON.stringify(readyTarget));
			await writeFile(
				join(volumeRoot, 'syscraft-isolated-overwrite', 'original.txt'),
				'original data',
			);
			const overwrite = {
				command: 'restore_volume',
				snapshot_id: saved.snapshot.id,
				resource_id: volume.resource_id,
				policy_id: policy,
				name: 'syscraft-isolated-overwrite',
				overwrite_resource_id: target.resource_id,
			};
			const attachment = (
				await fixture([
					'create',
					'--network',
					'none',
					'--mount',
					'type=volume,src=syscraft-isolated-overwrite,dst=/data,readonly',
					'busybox:1.37',
					'true',
				])
			).trim();
			const denied = await run(backupOperation(overwrite));
			assert.equal(denied.status, 'Failed', JSON.stringify(denied));
			assert.equal(denied.code, 'resource_conflict');
			assert.equal(denied.manual_intervention, false);
			assert.equal(
				await readFile(
					join(volumeRoot, 'syscraft-isolated-overwrite', 'original.txt'),
					'utf8',
				),
				'original data',
			);
			await fixture(['rm', attachment]);
			const cutover = backupOperation(overwrite);
			const completed = await run(cutover);
			assert.equal(completed.status, 'Succeeded', JSON.stringify(completed));
			const overwritten = completed.result as {
				restored_resource_id: string;
				rollback_volume: string;
				verified_files: number;
			};
			assert.equal(overwritten.restored_resource_id, target.resource_id);
			assert(overwritten.rollback_volume?.startsWith('syscraft-rollback-'));
			assert.equal(
				await readFile(
					join(volumeRoot, overwritten.rollback_volume!, 'original.txt'),
					'utf8',
				),
				'original data',
			);
			const output = await fixture([
				'run',
				'--rm',
				'--network',
				'none',
				'--mount',
				'type=volume,src=syscraft-isolated-overwrite,dst=/data,readonly',
				'busybox:1.37',
				'sh',
				'-ec',
				'cat /data/proof.txt; stat -c " %a %u %g" /data/proof.txt',
			]);
			assert.equal(output.trim(), 'proof 640 123 456');
			const stoppedAfterCutover = new Promise((resolve) => agent.once('exit', resolve));
			agent.kill('SIGTERM');
			await stoppedAfterCutover;
			const afterCutover = JSON.parse(await readFile(journalPath, 'utf8'));
			const oldDirectory = await stat(join(volumeRoot, overwritten.rollback_volume));
			const newDirectory = await stat(join(volumeRoot, 'syscraft-isolated-overwrite'));
			Object.assign(afterCutover.operations[cutover.id], {
				status: 'Running',
				progress: 85,
				result: { steps: ['creating_restore_volume', 'exchanging_verified_volume'] },
			});
			afterCutover.backup_recovery[cutover.id] = {
				volume_exchange: {
					original: [oldDirectory.dev, oldDirectory.ino],
					restored: [newDirectory.dev, newDirectory.ino],
					verified_files: overwritten.verified_files,
				},
				helpers: [],
				stopped: [],
				readers: {},
			};
			await writeFile(journalPath, JSON.stringify(afterCutover));
			agent = start(volumeRoot);
			await ready();
			const reconciled = await run(cutover);
			assert.equal(reconciled.status, 'Succeeded', JSON.stringify(reconciled));
			assert.deepEqual(reconciled.result, overwritten);
			assert.equal(
				(await stat(join(volumeRoot, 'syscraft-isolated-overwrite'))).ino,
				newDirectory.ino,
			);
			process.stdout.write(
				'Verified live bind-volume overwrite and retained rollback data.\n',
			);
		}
		await fixture(['image', 'rm', 'busybox:1.37.0']);
		process.stdout.write('Verified restored volume contents, mode, UID and GID.\n');
	}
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
	if (agent.exitCode === null && agent.signalCode === null) {
		const stopped = new Promise((r) => agent.once('exit', r));
		if (agent.kill('SIGTERM')) await stopped;
	}
	await rm(directory, { recursive: true, force: true });
}
