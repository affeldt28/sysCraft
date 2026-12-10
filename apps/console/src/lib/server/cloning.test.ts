import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

const mockIdentities = vi.hoisted(() => ({
	byRef: new Map<string, string>(),
}));

vi.mock('./agent-credentials', async (original) => ({
	...(await original<typeof import('./agent-credentials')>()),
	resolveAgentIdentity: vi.fn(async (ref: string) => mockIdentities.byRef.get(ref) ?? null),
}));

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { encryptBackupSecret } from './backup-secrets';
import { cloneWebsite, finishCrossServerCloneExport, listCloneRepositories } from './cloning';
import { createDatabaseInstance } from './databases';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	backupDestinations,
	backupRepositories,
	backupRuns,
	backupSecrets,
	databaseInstances,
	dockerResources,
	operations,
	servers,
	user,
	websites,
} from './db/schema';
import { unseal } from './operation-security';
import { agentOperationBody } from './operations';
import { createWebsite, wordpressRuntime } from './websites';

describe('website cloning service', () => {
	it('supports same-server live cloning and cross-server Restic S3 transfer staging', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-cloning-'));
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
			const [serverA] = await database().db.select().from(servers);
			const serverAIdentity = crypto.randomUUID();
			const serverBIdentity = crypto.randomUUID();
			const serverBId = crypto.randomUUID();
			await database().db.insert(servers).values({
				id: serverBId,
				name: 'Node B',
				hostname: 'node-b.example.test',
				endpointRef: 'remote://node-b',
				status: 'connected',
			});
			mockIdentities.byRef.set(serverA!.endpointRef, serverAIdentity);
			mockIdentities.byRef.set('remote://node-b', serverBIdentity);

			// Provision ready MariaDB hosting instances on both servers.
			for (const [sid, name] of [
				[serverA!.id, 'MariaDB A'],
				[serverBId, 'MariaDB B'],
			] as const) {
				const job = await createDatabaseInstance(
					{
						idempotencyKey: crypto.randomUUID(),
						serverId: sid,
						name,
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
					.where(eq(operations.id, job.id));
				await database()
					.db.update(databaseInstances)
					.set({ observedState: 'ready' })
					.where(eq(databaseInstances.id, job.resourceId));
			}

			const source = await createWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'blog',
					title: 'Original Blog',
					description: '',
					serverId: serverA!.id,
					hostname: 'blog.example.com',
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
				.where(eq(websites.id, source.id));

			// 1. Same-server clone queues immediate website_clone with clone_source.
			const sameClone = await cloneWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					sourceWebsiteId: source.id,
					targetServerId: serverA!.id,
					name: 'blog-copy',
					hostname: 'blog-copy.example.com',
					environmentKind: 'production',
				},
				'admin',
			);
			expect(sameClone.mode).toBe('same_server');
			expect(sameClone.website.sourceWebsiteId).toBe(source.id);
			const [sameOp] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, sameClone.operationId));
			expect(sameOp?.type).toBe('website_clone');
			expect(sameOp?.status).toBe('Pending');
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, sameClone.operationId));

			// 2. Cross-server clone rejects before S3 repository exists.
			await expect(
				cloneWebsite(
					{
						idempotencyKey: crypto.randomUUID(),
						sourceWebsiteId: source.id,
						targetServerId: serverBId,
						name: 'blog-eu',
						hostname: 'eu.blog.example.com',
						environmentKind: 'production',
					},
					'admin',
				),
			).rejects.toMatchObject({ code: 'validation_error' });

			// Provision sealed S3 backup repository on Server A.
			const repoId = crypto.randomUUID();
			const destId = crypto.randomUUID();
			const repoSecretId = crypto.randomUUID();
			const storageSecretId = crypto.randomUUID();
			await database().db.insert(dockerResources).values({
				id: repoId,
				serverId: serverA!.id,
				serverIdentity: serverAIdentity,
				projectId: repoId,
				kind: 'backup_repository',
				name: 'shared-s3',
			});
			await database()
				.db.insert(backupSecrets)
				.values([
					{
						id: repoSecretId,
						subjectId: repoId,
						purpose: 'repository',
						envelope: encryptBackupSecret({
							subjectId: repoId,
							purpose: 'repository',
							password: 'r'.repeat(48),
						}),
					},
					{
						id: storageSecretId,
						subjectId: destId,
						purpose: 'storage',
						envelope: encryptBackupSecret({
							subjectId: destId,
							purpose: 'storage',
							accessKey: 'clone-s3-access',
							secretKey: 'clone-s3-secret',
						}),
					},
				]);
			await database()
				.db.insert(backupDestinations)
				.values({
					id: destId,
					serverId: serverA!.id,
					name: 'S3 Clone Bucket',
					configuration: {
						type: 's3',
						endpoint: 'https://s3.example.invalid/',
						bucket: 'syscraft-backups',
						region: 'eu-central-1',
					},
					credentialId: storageSecretId,
				});
			await database().db.insert(backupRepositories).values({
				id: repoId,
				serverId: serverA!.id,
				destinationId: destId,
				name: 'Primary S3',
				credentialId: repoSecretId,
				health: 'ready',
			});

			const repos = await listCloneRepositories(serverA!.id);
			expect(repos).toHaveLength(1);
			expect(repos[0]?.bucket).toBe('syscraft-backups');

			// 3. Cross-server clone queues export on Server A and holds Waiting import on Server B.
			const crossClone = await cloneWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					sourceWebsiteId: source.id,
					targetServerId: serverBId,
					name: 'blog-node-b',
					hostname: 'node-b.blog.example.com',
					repositoryId: repoId,
					environmentKind: 'production',
				},
				'admin',
			);
			expect(crossClone.mode).toBe('cross_server');
			const [importOpBefore] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, crossClone.operationId));
			expect(importOpBefore?.status).toBe('Waiting');
			expect(importOpBefore?.serverId).toBe(serverBId);

			const [exportOp] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.type, 'backup_clone_export'));
			expect(exportOp?.serverId).toBe(serverA!.id);
			// Ensure agentOperationBody strips cloneImportPlan before dispatching export to Server A.
			const dispatchedJson = agentOperationBody(exportOp!.payload!);
			expect(dispatchedJson).not.toContain('cloneImportPlan');

			const snapshotId = 'a'.repeat(64);
			await database()
				.db.update(backupRuns)
				.set({ status: 'Succeeded', snapshotId })
				.where(eq(backupRuns.operationId, exportOp!.id));

			await database().db.transaction(async (tx) => {
				await finishCrossServerCloneExport(tx, exportOp!, {
					status: 'Succeeded',
					result: { snapshot: { id: snapshotId } },
				});
			});

			const [importOpAfter] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, crossClone.operationId));
			expect(importOpAfter?.status).toBe('Pending');
			const decodedImport = unseal(importOpAfter!.payload!) as {
				request: {
					spec: {
						command: string;
						restore?: {
							snapshot_id: string;
							source_server_identity: string;
							clone_mode: boolean;
						};
					};
				};
			};
			expect(decodedImport.request.spec.command).toBe('clone');
			expect(decodedImport.request.spec.restore?.snapshot_id).toBe(snapshotId);
			expect(decodedImport.request.spec.restore?.source_server_identity).toBe(
				serverAIdentity,
			);
			expect(decodedImport.request.spec.restore?.clone_mode).toBe(true);
		} finally {
			await closeDatabase();
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	}, 15_000);
});
