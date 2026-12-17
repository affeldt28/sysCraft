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
	backupSecrets,
	backupSnapshots,
	databaseInstances,
	dockerResources,
	maintenancePolicies,
	maintenanceRuns,
	operations,
	servers,
	user,
} from './db/schema';
import {
	finishMaintenanceOperation,
	getWebsiteMaintenance,
	listMaintenanceOverview,
	runWebsiteMaintenance,
	scheduleMaintenance,
	upsertMaintenancePolicy,
} from './maintenance';
import { listNotifications, markNotificationRead } from './notifications';
import { unseal } from './operation-security';
import { upsertRoleAssignment } from './rbac';
import { createWebsite, wordpressRuntime } from './websites';

describe('scheduled WordPress maintenance service', () => {
	it('enforces operation locks and backup requirements, executes due schedules, and notifies on failure', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-maint-srv-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = directory;
		process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);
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

			const created = await createWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'wp-maint',
					title: 'WP Maintenance',
					description: '',
					serverId: host!.id,
					hostname: 'wp-maint.example.com',
					runtime: wordpressRuntime.defaultConfiguration,
					adminUsername: 'owner',
					adminEmail: 'owner@example.test',
					adminPassword: 'maint-owner-password-1234',
					language: 'en_US',
				},
				'admin',
			);

			// Upsert auto policy while initial deploy operation is still Pending
			const policy = await upsertMaintenancePolicy(
				{
					websiteId: created.id,
					enabled: true,
					scheduleCron: '0 3 * * 0',
					timezone: 'UTC',
					coreMode: 'auto',
					containerAutoUpdate: true,
					pluginMode: 'notify',
					themeMode: 'manual',
					requireBackup: true,
					backupMaxAgeHours: 24,
				},
				'admin',
			);
			expect(policy.enabled).toBe(true);
			expect(policy.containerAutoUpdate).toBe(true);
			expect(policy.nextRunAt).toBeTruthy();

			// Make policy due right now while deploy operation holds lock -> must record Skipped without overlap
			await database()
				.db.update(maintenancePolicies)
				.set({ nextRunAt: new Date(Date.now() - 60_000) })
				.where(eq(maintenancePolicies.id, policy.id));
			expect(await scheduleMaintenance(new Date())).toBe(0);

			let details = await getWebsiteMaintenance(created.id);
			expect(details.runs[0]?.status).toBe('Skipped');

			// Also verify manual trigger refuses overlapping with active op
			await expect(
				runWebsiteMaintenance(
					{
						idempotencyKey: crypto.randomUUID(),
						websiteId: created.id,
						scopes: ['core'],
						checkOnly: true,
					},
					'admin',
				),
			).rejects.toMatchObject({ code: 'conflict' });

			// Clear website operation lock, trigger auto policy without backup -> must fail & emit warning notification
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.resourceId, created.id));
			await database()
				.db.update(maintenancePolicies)
				.set({ nextRunAt: new Date(Date.now() - 60_000) })
				.where(eq(maintenancePolicies.id, policy.id));
			expect(await scheduleMaintenance(new Date())).toBe(0);

			details = await getWebsiteMaintenance(created.id);
			expect(details.runs[0]?.status).toBe('Failed');
			let notes = await listNotifications();
			expect(
				notes.some((n) => n.category === 'maintenance' && n.severity === 'warning'),
			).toBe(true);

			// Seed a fresh completed backup for the website, re-arm policy -> scheduled update runs
			const destId = crypto.randomUUID();
			const repoId = crypto.randomUUID();
			const bPolicyId = crypto.randomUUID();
			const credId = crypto.randomUUID();
			await database().db.insert(dockerResources).values({
				id: repoId,
				serverId: host!.id,
				serverIdentity: 'test-identity',
				projectId: repoId,
				kind: 'backup_repository',
				name: 'primary-backups',
			});
			await database().db.insert(backupSecrets).values({
				id: credId,
				subjectId: repoId,
				purpose: 'repository',
				envelope: 'sealed-test',
			});
			await database()
				.db.insert(backupDestinations)
				.values({
					id: destId,
					serverId: host!.id,
					name: 'Local repo',
					configuration: { type: 'local' },
				});
			await database().db.insert(backupRepositories).values({
				id: repoId,
				serverId: host!.id,
				destinationId: destId,
				name: 'Repo',
				credentialId: credId,
				health: 'ready',
			});
			await database()
				.db.insert(backupPolicies)
				.values({
					id: bPolicyId,
					serverId: host!.id,
					repositoryId: repoId,
					name: 'WP daily',
					resourceType: 'website',
					resourceId: created.id,
					websiteId: created.id,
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
			const backupRunId = crypto.randomUUID();
			await database().db.insert(backupRuns).values({
				id: backupRunId,
				policyId: bPolicyId,
				repositoryId: repoId,
				resourceId: created.id,
				window: new Date(),
				status: 'Succeeded',
				completedAt: new Date(),
			});
			await database()
				.db.update(maintenancePolicies)
				.set({ nextRunAt: new Date(Date.now() - 60_000) })
				.where(eq(maintenancePolicies.id, policy.id));

			expect(await scheduleMaintenance(new Date())).toBe(0);
			await database()
				.db.insert(backupSnapshots)
				.values({
					id: crypto.randomUUID(),
					repositoryId: repoId,
					policyId: bPolicyId,
					resourceId: created.id,
					resourceType: 'website',
					runId: backupRunId,
					resticId: 'a'.repeat(64),
					metadata: {},
					verification: 'metadata_verified',
				});
			await database()
				.db.update(maintenancePolicies)
				.set({ nextRunAt: new Date(Date.now() - 60_000) })
				.where(eq(maintenancePolicies.id, policy.id));

			expect(await scheduleMaintenance(new Date())).toBe(1);
			const [runningRun] = await database()
				.db.select()
				.from(maintenanceRuns)
				.where(eq(maintenanceRuns.status, 'Running'));
			expect(runningRun?.operationIds).toHaveLength(1);
			expect(runningRun?.scopes).toContain('container');

			const [opRow] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, runningRun!.operationIds[0]!));

			expect(opRow?.type).toBe('website_container_maintenance');
			expect(unseal(opRow!.payload!)).toMatchObject({
				request: {
					spec: {
						command: 'configure',
						refresh_image: true,
						acknowledge_no_backup: true,
						wordpress_command: 'core_update',
						runtime: { php: { version: '8.4' } },
					},
				},
			});

			await database().db.transaction(async (tx) => {
				await finishMaintenanceOperation(tx, opRow!, {
					status: 'Failed',
					code: 'wp_cli_failed',
				});
			});

			details = await getWebsiteMaintenance(created.id);
			expect(details.runs[0]?.status).toBe('Failed');
			notes = await listNotifications();
			const crit = notes.find((n) => n.severity === 'critical');
			expect(crit).toBeTruthy();
			expect(crit?.read).toBe(false);

			await markNotificationRead(crit!.id);
			const afterRead = await listNotifications();
			expect(afterRead.find((n) => n.id === crit!.id)?.read).toBe(true);

			// Scoped user maintenance overview must push allowed website IDs into SQL before limit(100)
			await database().db.insert(user).values({
				id: 'scoped-user',
				name: 'Scoped User',
				email: 'scoped@test.example',
				role: 'member',
			});
			await upsertRoleAssignment(
				{
					userId: 'scoped-user',
					roleId: 'viewer',
					scopeType: 'website',
					websiteId: created.id,
				},
				'admin',
			);
			const otherSite = await createWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'wp-other',
					title: 'WP Other',
					description: '',
					serverId: host!.id,
					hostname: 'wp-other.example.com',
					runtime: wordpressRuntime.defaultConfiguration,
					adminUsername: 'owner',
					adminEmail: 'owner2@example.test',
					adminPassword: 'maint-owner-password-1234',
					language: 'en_US',
				},
				'admin',
			);
			const baseTime = Date.now() + 60_000;
			await database()
				.db.insert(maintenanceRuns)
				.values(
					Array.from({ length: 105 }, (_, i) => ({
						id: crypto.randomUUID(),
						websiteId: otherSite.id,
						policyId: null,
						trigger: 'manual' as const,
						status: 'Succeeded' as const,
						scopes: ['core'],
						operationIds: [],
						summary: `Other run ${i}`,
						startedAt: new Date(baseTime + i * 1000),
						completedAt: new Date(baseTime + i * 1000),
						createdAt: new Date(baseTime + i * 1000),
					})),
				);
			const scopedOverview = await listMaintenanceOverview('scoped-user');
			expect(scopedOverview.runs.some((r) => r.websiteId === created.id)).toBe(true);
			expect(scopedOverview.runs.every((r) => r.websiteId === created.id)).toBe(true);
		} finally {
			await closeDatabase().catch(() => undefined);
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
