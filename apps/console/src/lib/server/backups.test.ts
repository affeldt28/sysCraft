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
				body.request.spec.request.command === 'initialize'
					? { repository_id: 'a'.repeat(64), format: 2, remote: false }
					: { verification: 'repository_checked', full_data: false },
		};
	},
}));

import {
	backupOverview,
	commandRepository,
	createRepository,
	exportRepositoryRecovery,
} from './backups';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	auditEvents,
	backupRepositories,
	backupSecrets,
	operations,
	servers,
	user,
} from './db/schema';
import { tick } from './operations';

it('authorizes repository operations, protects credentials, deduplicates admission and records checked health', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ferrix-backup-control-')),
		previous = { ...process.env };
	const globals = globalThis as typeof globalThis & {
		__ferrixWorker?: ReturnType<typeof setInterval>;
		__ferrixWorkerBusy?: boolean;
	};
	process.env.FERRIX_DEV_MANAGED = '1';
	process.env.FERRIX_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
	process.env.FERRIX_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);
	process.env.FERRIX_AGENT_ID = 'backup-test-agent';
	delete process.env.FERRIX_AGENTS;
	globals.__ferrixWorker = setInterval(() => {
		/* Tests dispatch the durable worker explicitly. */
	}, 1000000);
	globals.__ferrixWorker.unref();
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
		const audit = await db.select().from(auditEvents);
		expect(audit.some((e) => e.action === 'backup_repository.recovery_export')).toBe(true);
		expect(JSON.stringify(audit)).not.toContain(recovery.password);
	} finally {
		if (globals.__ferrixWorker) clearInterval(globals.__ferrixWorker);
		delete globals.__ferrixWorker;
		globals.__ferrixWorkerBusy = false;
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
