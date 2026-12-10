import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { createDatabaseInstance } from './databases';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	backupDestinations,
	backupPolicies,
	backupRepositories,
	backupRuns,
	databaseInstances,
	dockerResources,
	operations,
	servers,
	user,
	websites,
} from './db/schema';
import {
	createStagingEnvironment,
	getStagingEnvironment,
	htpasswdShaEntry,
	listStagingEnvironments,
	promoteStagingToProduction,
	refreshStagingFromProduction,
	updateStagingProtection,
} from './staging';
import { createWebsite, wordpressRuntime } from './websites';

describe('WordPress staging control plane service', () => {
	it('generates valid SHA htpasswd entries and rejects malformed inputs', () => {
		const entry = htpasswdShaEntry('reviewer', 'correct-horse-battery-staple');
		expect(entry.startsWith('reviewer:{SHA}')).toBe(true);
		expect(() => htpasswdShaEntry('bad user', 'correct-horse-battery-staple')).toThrow();
		expect(() => htpasswdShaEntry('reviewer', 'has:colon-inside')).toThrow();
		expect(() => htpasswdShaEntry('reviewer', 'short')).toThrow();
	});

	it('creates isolated staging, blocks unbacked promotion, and promotes with backup verification', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-staging-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = directory;
		process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);
		delete process.env.SYSCRAFT_AGENTS;

		try {
			await initializeDatabase();
			await database()
				.db.insert(user)
				.values({ id: 'admin', name: 'Admin', email: 'admin@test.example', role: 'admin' });
			const [host] = await database().db.select().from(servers);

			const instanceJob = await createDatabaseInstance(
				{
					idempotencyKey: crypto.randomUUID(),
					serverId: host!.id,
					name: 'Hosting MariaDB',
					engine: 'mariadb',
					version: '11.8',
					cpu_cores: 1,
					memory_mib: 512,
					max_connections: 50,
				},
				'admin',
			);
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, instanceJob.id));
			await database()
				.db.update(databaseInstances)
				.set({ observedState: 'ready' })
				.where(eq(databaseInstances.id, instanceJob.resourceId));

			const prod = await createWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'shop',
					title: 'Production Shop',
					description: '',
					serverId: host!.id,
					hostname: 'shop.example.com',
					runtime: wordpressRuntime.defaultConfiguration,
					adminUsername: 'owner',
					adminEmail: 'owner@example.test',
					adminPassword: 'prod-owner-password-1234',
					language: 'en_US',
				},
				'admin',
			);
			await database().db.update(operations).set({ status: 'Succeeded', payload: null });
			await database()
				.db.update(websites)
				.set({
					lastDeploymentAt: new Date(),
					observedState: 'running',
					provisioningStatus: 'Succeeded',
				})
				.where(eq(websites.id, prod.id));

			const createInput = {
				idempotencyKey: crypto.randomUUID(),
				sourceWebsiteId: prod.id,
				name: 'shop-staging',
				hostname: 'staging.shop.example.com',
				accessProtection: {
					mode: 'basic_auth_and_ip' as const,
					basicAuthUsername: 'reviewer',
					basicAuthPassword: 'secret-staging-password-99',
					allowedCidrs: ['203.0.113.0/24'],
					blockIndexing: true,
				},
				safetyConfig: {
					wpEnvironmentType: 'staging' as const,
					disableOutboundMail: true,
					disableWpCron: true,
					blockIndexing: true,
					blockExternalHttp: true,
				},
			};

			const created = await createStagingEnvironment(createInput, 'admin');
			expect(created.website.environmentKind).toBe('staging');
			expect(created.website.sourceWebsiteId).toBe(prod.id);
			expect(created.website.stagingConfig?.accessProtection.basicAuthUsername).toBe(
				'reviewer',
			);
			expect(JSON.stringify(created)).not.toContain('secret-staging-password-99');

			// Idempotent retry returns the identical website without creating a second site.
			const retry = await createStagingEnvironment(createInput, 'admin');
			expect(retry.website.id).toBe(created.website.id);

			// Complete staging creation operation cleanly.
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, created.operationId));
			await database()
				.db.update(websites)
				.set({
					lastDeploymentAt: new Date(),
					observedState: 'running',
					provisioningStatus: 'Succeeded',
				})
				.where(eq(websites.id, created.website.id));

			const list = await listStagingEnvironments(prod.id);
			expect(list).toHaveLength(1);
			expect(list[0]?.id).toBe(created.website.id);

			const details = await getStagingEnvironment(created.website.id);
			expect(details.hasRecentProductionBackup).toBe(false);
			expect(details.sourceWebsite.id).toBe(prod.id);

			// Refresh staging from production.
			const refreshOp = await refreshStagingFromProduction(
				{
					idempotencyKey: crypto.randomUUID(),
					stagingWebsiteId: created.website.id,
					mode: 'files_and_database',
				},
				'admin',
			);
			expect(refreshOp.type).toBe('staging_refresh');
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, refreshOp.id));

			// Update access protection without leaking password.
			const protectOp = await updateStagingAccessProtection(created.website.id);
			expect(protectOp.type).toBe('staging_protect');
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, protectOp.id));

			// Promotion MUST fail without a recent completed production backup.
			await expect(
				promoteStagingToProduction(
					{
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: created.website.id,
						mode: 'files_and_database',
						confirmProductionDomain: 'shop.example.com',
						acknowledgeOverwrite: true,
					},
					'admin',
				),
			).rejects.toMatchObject({ code: 'validation_error' });

			// Record a recent completed backup for production.
			const destId = crypto.randomUUID();
			const repoId = crypto.randomUUID();
			const policyId = crypto.randomUUID();
			await database().db.insert(dockerResources).values({
				id: repoId,
				serverId: host!.id,
				serverIdentity: 'test-identity',
				projectId: repoId,
				kind: 'backup_repository',
				name: 'primary-backups',
			});
			await database()
				.db.insert(backupDestinations)
				.values({
					id: destId,
					serverId: host!.id,
					name: 'Local repo',
					configuration: { type: 'local' },
				});
			await database()
				.db.insert(backupRepositories)
				.values({
					id: repoId,
					serverId: host!.id,
					destinationId: destId,
					name: 'Repo',
					credentialId: await insertBackupSecret(repoId),
					health: 'ready',
				});
			await database()
				.db.insert(backupPolicies)
				.values({
					id: policyId,
					serverId: host!.id,
					repositoryId: repoId,
					name: 'Prod WP daily',
					resourceType: 'website',
					resourceId: prod.id,
					websiteId: prod.id,
					cron: '0 2 * * *',
					timezone: 'UTC',
					consistency: 'best_effort',
					retention: {
						last: 3,
						hourly: 0,
						daily: 7,
						weekly: 4,
						monthly: 1,
						yearly: 0,
					},
					limits: {
						timeout_seconds: 480,
						temporary_bytes: 1024 * 1024 * 1024,
						upload_kib: 0,
						download_kib: 0,
					},
					enabled: true,
					nextRunAt: new Date(Date.now() + 86400_000),
					createdBy: 'admin',
				});
			await database()
				.db.insert(backupRuns)
				.values({
					id: crypto.randomUUID(),
					policyId,
					repositoryId: repoId,
					resourceId: prod.id,
					window: new Date(),
					status: 'Succeeded',
					startedAt: new Date(Date.now() - 600_000),
					completedAt: new Date(Date.now() - 300_000),
				});

			// Domain confirmation mismatch MUST fail even with backup present.
			await expect(
				promoteStagingToProduction(
					{
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: created.website.id,
						mode: 'database_only',
						confirmProductionDomain: 'wrong.example.com',
						acknowledgeOverwrite: true,
					},
					'admin',
				),
			).rejects.toMatchObject({ code: 'validation_error' });

			// Promotion succeeds when backup + confirmation are present.
			const promoteOp = await promoteStagingToProduction(
				{
					idempotencyKey: crypto.randomUUID(),
					stagingWebsiteId: created.website.id,
					mode: 'files_and_database',
					confirmProductionDomain: 'shop.example.com',
					acknowledgeOverwrite: true,
				},
				'admin',
			);
			expect(promoteOp.type).toBe('staging_promote');
			expect(promoteOp.resourceId).toBe(prod.id);

			// Concurrent operation on staging is rejected while promote is Pending on prod.
			await expect(
				refreshStagingFromProduction(
					{
						idempotencyKey: crypto.randomUUID(),
						stagingWebsiteId: created.website.id,
						mode: 'files_only',
					},
					'admin',
				),
			).rejects.toMatchObject({ code: 'conflict' });
		} finally {
			await closeDatabase();
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});

async function updateStagingAccessProtection(stagingWebsiteId: string) {
	return updateStagingProtection(
		{
			idempotencyKey: crypto.randomUUID(),
			stagingWebsiteId,
			accessProtection: {
				mode: 'ip_allowlist',
				allowedCidrs: ['198.51.100.10/32'],
				blockIndexing: true,
			},
		},
		'admin',
	);
}

async function insertBackupSecret(repoId: string) {
	const { backupSecrets } = await import('./db/schema');
	const id = crypto.randomUUID();
	await database().db.insert(backupSecrets).values({
		id,
		subjectId: repoId,
		purpose: 'repository',
		envelope: 'sealed-test',
	});
	return id;
}
