import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));
vi.mock('./agent', () => ({
	agentQuery: async () => ({ identity: 'backup-test-agent' }),
	requestAgent: async (
		_ref: string,
		_path: string,
		_id: string,
		_env: unknown,
		_timeout: unknown,
		mutation: { body: string },
	) => {
		const body = JSON.parse(mutation.body);
		expect(body.backupTransition).toBeUndefined();
		const request = body.request.spec.request;
		const sourceId = request.source?.volume_id ?? request.source?.server_id;
		const volume = request.source?.type === 'volume';
		const captured =
			request.command === 'backup'
				? {
						snapshot: {
							id: (volume ? 'd' : 'c').repeat(64),
							time: new Date().toISOString(),
							tags: [
								`syscraft-repository:${body.resource_id}`,
								`syscraft-resource:${sourceId}`,
								`syscraft-policy:${request.policy_id}`,
								`syscraft-run:${request.run_id}`,
							],
							paths: ['/payload'],
						},
						bytes: 123,
						verification: 'metadata_verified',
						manifest: {
							format: 1,
							resource_type: request.source.type,
							resource_id: sourceId,
							engine_version: null,
							engine: null,
							consistency: request.consistency,
							files: [volume ? 'files.tar' : 'configuration.json'],
							agent_version: '0.1.0',
						},
					}
				: null;
		if (request.command === 'test_volume') {
			expect(request).toMatchObject({
				resource_id: expect.any(String),
				snapshot_id: 'd'.repeat(64),
			});
		}
		const overwrite =
			request.command === 'restore_volume' && request.overwrite_resource_id
				? {
						verification: 'restore_tested',
						restored_resource_id: request.overwrite_resource_id,
						restored_docker_id: request.name,
						rollback_volume: `syscraft-rollback-${body.id}`,
						verified_files: 1,
					}
				: null;
		return {
			id: body.id,
			resource_id: body.resource_id,
			status: 'Succeeded',
			progress: 100,
			code: null,
			docker_id: null,
			digest: null,
			manual_intervention: false,
			fingerprint: 'fixture',
			result:
				overwrite ??
				(request.command === 'test_volume'
					? { verification: 'restore_tested', verified_files: 1 }
					: captured
						? captured
						: body.request.spec.request.command === 'initialize'
							? { repository_id: 'a'.repeat(64), format: 2, remote: false }
							: request.command === 'verify_files'
								? { verification: 'files_verified', bytes: 123 }
								: request.command === 'retention_preview'
									? { preview: ['c'.repeat(64)] }
									: request.command === 'retention_apply'
										? {
												removed: request.approved,
												verification: 'repository_checked',
												full_data: false,
											}
										: request.command === 'prune'
											? {
													pruned: true,
													verification: 'repository_checked',
													full_data: false,
												}
											: {
													verification: 'repository_checked',
													full_data: false,
												}),
		};
	},
}));

import {
	backupOverview,
	commandRepository,
	createRepository,
	exportRepositoryRecovery,
	requestBackup,
	requestRestore,
	saveBackupPolicy,
} from './backups';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	auditEvents,
	backupRepositories,
	backupRestores,
	backupRuns,
	backupSecrets,
	backupSnapshots,
	dockerResources,
	operations,
	servers,
	user,
} from './db/schema';
import { tick } from './operations';

it('authorizes repository operations, protects credentials, deduplicates admission and records checked health', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-backup-control-')),
		previous = { ...process.env };
	const globals = globalThis as typeof globalThis & {
		__sysCraftWorker?: ReturnType<typeof setInterval>;
		__sysCraftWorkerBusy?: boolean;
	};
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);
	process.env.SYSCRAFT_AGENT_ID = 'backup-test-agent';
	delete process.env.SYSCRAFT_AGENTS;
	globals.__sysCraftWorker = setInterval(() => {
		/* Tests dispatch the durable worker explicitly. */
	}, 1000000);
	globals.__sysCraftWorker.unref();
	try {
		await initializeDatabase();
		const db = database().db;
		await db.insert(user).values([
			{
				id: 'administrator',
				name: 'Administrator',
				email: 'admin@backup.test',
				role: 'admin',
			},
			{ id: 'viewer', name: 'Viewer', email: 'viewer@backup.test', role: 'viewer' },
		]);
		const [host] = await db.select().from(servers);
		const input = {
			idempotencyKey: crypto.randomUUID(),
			serverId: host!.id,
			name: 'Private backups',
			destination: { type: 'local' as const },
		};
		await expect(createRepository(input, 'viewer')).rejects.toThrow('forbidden');
		const job = await createRepository(input, 'administrator');
		expect((await createRepository(input, 'administrator')).id).toBe(job.id);
		await expect(
			createRepository({ ...input, name: 'Changed intent' }, 'administrator'),
		).rejects.toThrow();
		await expect(
			commandRepository(
				{
					idempotencyKey: crypto.randomUUID(),
					repositoryId: job.resourceId,
					command: 'check',
				},
				'administrator',
			),
		).rejects.toThrow('conflict');
		await tick();
		const [repo] = await db.select().from(backupRepositories);
		expect(repo?.health).toBe('ready');
		expect(repo?.repositoryIdentifier).toBe('a'.repeat(64));
		const recovery = await exportRepositoryRecovery(
			job.resourceId,
			'Private backups',
			'administrator',
		);
		const [secret] = await db.select().from(backupSecrets);
		expect(secret?.envelope).not.toContain(recovery.password);
		expect(JSON.stringify(await backupOverview())).not.toContain(recovery.password);
		expect(JSON.stringify(await backupOverview())).not.toContain('credentialId');
		await expect(
			exportRepositoryRecovery(job.resourceId, 'wrong', 'administrator'),
		).rejects.toThrow('validation error');
		await expect(
			exportRepositoryRecovery(job.resourceId, 'Private backups', 'viewer'),
		).rejects.toThrow('forbidden');
		const check = await commandRepository(
			{ idempotencyKey: crypto.randomUUID(), repositoryId: job.resourceId, command: 'check' },
			'administrator',
		);
		await tick();
		const [complete] = await db.select().from(operations).where(eq(operations.id, check.id));
		expect(complete?.status).toBe('Succeeded');
		expect(complete?.payload).toBeNull();
		const [checked] = await db.select().from(backupRepositories);
		expect(checked?.lastCheckedAt).toBeInstanceOf(Date);
		const policy = await saveBackupPolicy(
			{
				name: 'Control plane definitions',
				repositoryId: job.resourceId,
				source: { resourceType: 'configuration', resourceId: host!.id },
				cron: '0 * * * *',
				timezone: 'UTC',
				consistency: 'offline',
				enabled: false,
				retention: { last: 2, hourly: 0, daily: 0, weekly: 0, monthly: 0, yearly: 0 },
				limits: {
					timeout_seconds: 480,
					temporary_bytes: 10485760,
					upload_kib: 0,
					download_kib: 0,
				},
			},
			'administrator',
		);
		const request = {
			policyId: policy.id,
			idempotencyKey: crypto.randomUUID(),
			acknowledgeDowntime: false,
		};
		const backup = await requestBackup(request, 'administrator');
		expect((await requestBackup(request, 'administrator')).id).toBe(backup.id);
		await expect(
			requestBackup({ ...request, idempotencyKey: crypto.randomUUID() }, 'administrator'),
		).rejects.toThrow('conflict');
		await tick();
		const [run] = await db.select().from(backupRuns);
		expect(run?.status).toBe('Succeeded');
		const [snapshot] = await db.select().from(backupSnapshots);
		expect(snapshot?.verification).toBe('metadata_verified');
		expect(snapshot?.resticId).toBe('c'.repeat(64));
		const verify = {
			idempotencyKey: crypto.randomUUID(),
			snapshotId: snapshot!.id,
			mode: 'files' as const,
			targetName: 'Verify recovery files',
			acknowledgeDataLoss: false,
			acknowledgeDowntime: false,
		};
		await expect(requestRestore(verify, 'viewer')).rejects.toThrow('forbidden');
		const restore = await requestRestore(verify, 'administrator');
		expect((await requestRestore(verify, 'administrator')).id).toBe(restore.id);
		await tick();
		const overview = await backupOverview();
		expect(overview.restores[0]).toMatchObject({ status: 'Succeeded', filesVerified: true });
		expect(overview.snapshots[0]?.verification).toBe('metadata_verified');
		await commandRepository(
			{
				idempotencyKey: crypto.randomUUID(),
				repositoryId: job.resourceId,
				command: 'retention_preview',
				policyId: policy.id,
			},
			'administrator',
		);
		await tick();
		const [review] = (await backupOverview()).reviews;
		expect(review?.snapshotIds).toEqual(['c'.repeat(64)]);
		await expect(
			commandRepository(
				{
					idempotencyKey: crypto.randomUUID(),
					repositoryId: job.resourceId,
					command: 'retention_apply',
					policyId: policy.id,
					previewId: review?.id,
					confirmName: 'wrong repository',
				},
				'administrator',
			),
		).rejects.toMatchObject({ code: 'validation_error' });
		await db
			.update(backupRestores)
			.set({ status: 'Running' })
			.where(eq(backupRestores.operationId, restore.id));
		await expect(
			commandRepository(
				{
					idempotencyKey: crypto.randomUUID(),
					repositoryId: job.resourceId,
					command: 'retention_apply',
					policyId: policy.id,
					previewId: review?.id,
					confirmName: 'Private backups',
				},
				'administrator',
			),
		).rejects.toMatchObject({ code: 'conflict' });
		await db
			.update(backupRestores)
			.set({ status: 'Succeeded' })
			.where(eq(backupRestores.operationId, restore.id));
		await commandRepository(
			{
				idempotencyKey: crypto.randomUUID(),
				repositoryId: job.resourceId,
				command: 'retention_apply',
				policyId: policy.id,
				previewId: review?.id,
				confirmName: 'Private backups',
			},
			'administrator',
		);
		await tick();
		expect((await backupOverview()).snapshots).toHaveLength(0);
		expect((await backupOverview()).reviews[0]?.appliedAt).toBeInstanceOf(Date);
		await commandRepository(
			{
				idempotencyKey: crypto.randomUUID(),
				repositoryId: job.resourceId,
				command: 'prune',
				confirmName: 'Private backups',
			},
			'administrator',
		);
		await tick();
		expect((await backupOverview()).repositories[0]?.health).toBe('checked');

		const volumeId = crypto.randomUUID();
		await db.insert(dockerResources).values({
			id: volumeId,
			serverId: host!.id,
			serverIdentity: 'backup-test-agent',
			projectId: crypto.randomUUID(),
			kind: 'volume',
			name: 'fixture-volume',
			dockerId: 'fixture-volume',
		});
		const volumePolicy = await saveBackupPolicy(
			{
				name: 'Volume test fixture',
				repositoryId: job.resourceId,
				source: { resourceType: 'volume', resourceId: volumeId },
				cron: '0 * * * *',
				timezone: 'UTC',
				consistency: 'offline',
				enabled: false,
				retention: { last: 1, hourly: 0, daily: 0, weekly: 0, monthly: 0, yearly: 0 },
				limits: {
					timeout_seconds: 480,
					temporary_bytes: 10485760,
					upload_kib: 0,
					download_kib: 0,
				},
			},
			'administrator',
		);
		await requestBackup(
			{
				policyId: volumePolicy.id,
				idempotencyKey: crypto.randomUUID(),
				acknowledgeDowntime: true,
			},
			'administrator',
		);
		await tick();
		const [volumeSnapshot] = await db
			.select()
			.from(backupSnapshots)
			.where(eq(backupSnapshots.resourceId, volumeId));
		const testVolume = {
			...verify,
			idempotencyKey: crypto.randomUUID(),
			snapshotId: volumeSnapshot!.id,
			mode: 'test' as const,
		};
		await expect(requestRestore(testVolume, 'viewer')).rejects.toThrow('forbidden');
		await requestRestore(testVolume, 'administrator');
		await tick();
		const tested = await backupOverview();
		expect(
			tested.restores.find((restore) => restore.snapshotId === volumeSnapshot!.id),
		).toMatchObject({ status: 'Succeeded', resourceVerified: true, targetResourceId: null });
		expect(tested.snapshots[0]?.verification).toBe('restore_tested');
		expect(
			await db.select().from(dockerResources).where(eq(dockerResources.kind, 'volume')),
		).toHaveLength(1);
		const overwrite = {
			...testVolume,
			idempotencyKey: crypto.randomUUID(),
			mode: 'overwrite' as const,
			targetName: 'fixture-volume',
			confirmName: 'fixture-volume',
			acknowledgeDataLoss: true,
			acknowledgeDowntime: true,
		};
		await expect(requestRestore(overwrite, 'viewer')).rejects.toThrow('forbidden');
		await expect(
			requestRestore({ ...overwrite, confirmName: 'wrong' }, 'administrator'),
		).rejects.toMatchObject({ code: 'validation_error' });
		await expect(
			requestRestore({ ...overwrite, acknowledgeDowntime: false }, 'administrator'),
		).rejects.toMatchObject({ code: 'validation_error' });
		const queued = await requestRestore(overwrite, 'administrator');
		expect((await requestRestore(overwrite, 'administrator')).id).toBe(queued.id);
		await tick();
		const completed = await backupOverview();
		const rollbackVolume = `syscraft-rollback-${queued.id}`;
		expect(
			completed.restores.find((restore) => restore.operationId === queued.id),
		).toMatchObject({
			status: 'Succeeded',
			resourceVerified: true,
			targetResourceId: volumeId,
			rollbackVolume,
		});
		const [registered] = await db
			.select()
			.from(dockerResources)
			.where(eq(dockerResources.name, rollbackVolume));
		expect(registered?.dockerId).toBe(rollbackVolume);

		expect(JSON.stringify(await backupOverview())).not.toContain(recovery.password);
		const audit = await db.select().from(auditEvents);
		expect(audit.some((e) => e.action === 'backup_repository.recovery_export')).toBe(true);
		expect(JSON.stringify(audit)).not.toContain(recovery.password);
	} finally {
		if (globals.__sysCraftWorker) clearInterval(globals.__sysCraftWorker);
		delete globals.__sysCraftWorker;
		globals.__sysCraftWorkerBusy = false;
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
