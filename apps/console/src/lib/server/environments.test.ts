import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { closeDatabase, database, initializeDatabase } from './db';
import { auditEvents, operations, servers, user } from './db/schema';
import {
	applyWebsiteEnvironment,
	deleteEnvironmentVariable,
	listWebsiteEnvironments,
	upsertEnvironmentVariable,
	upsertWebsiteEnvironment,
} from './environments';
import { createGitWebsite } from './git-deployments';
import { unseal } from './operation-security';

describe('application environment configuration service', () => {
	it('masks secrets from DTOs and audit logs, tracks pending restarts, and creates apply operations', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-env-srv-'));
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

			const created = await createGitWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'env-app',
					title: 'Env App',
					description: '',
					serverId: host!.id,
					hostname: 'env-app.example.com',
					cpuCores: 1,
					memoryMib: 512,
					restartPolicy: 'unless-stopped',
					git: {
						repositoryUrl: 'https://git.example.org/org/env-app.git',
						branch: 'main',
						buildStrategy: 'dockerfile',
						rootDirectory: '.',
						buildImage: 'node:24-bookworm-slim',
						buildCommand: 'npm ci && npm run build',
						outputDirectory: 'dist',
						dockerfilePath: 'Dockerfile',
						port: 3000,
					},
				},
				'admin',
			);
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.resourceId, created.website.id));

			const env = await upsertWebsiteEnvironment(
				{
					websiteId: created.website.id,
					name: 'production',
					label: 'Production',
					domains: ['env-app.example.com'],
					cpuCores: 2,
					memoryMib: 1024,
					accessMode: 'public',
					allowedCidrs: [],
					autoDeployBranch: 'release',
				},
				'admin',
			);
			expect(env.pendingRestart).toBe(true);

			const secretValue = 'super-sensitive-stripe-secret-key';
			const secretVar = await upsertEnvironmentVariable(
				{
					environmentId: env.id,
					key: 'BILLING_KEY',
					value: secretValue,
					isSecret: true,
				},
				'admin',
			);
			const plainVar = await upsertEnvironmentVariable(
				{
					environmentId: env.id,
					key: 'LOG_LEVEL',
					value: 'info',
					isSecret: false,
				},
				'admin',
			);

			expect(secretVar.value).toBeNull();
			expect(secretVar.hasValue).toBe(true);
			expect(secretVar.fingerprint).toBeTruthy();
			expect(plainVar.value).toBe('info');

			const listed = await listWebsiteEnvironments(created.website.id);
			expect(JSON.stringify(listed)).not.toContain(secretValue);
			const audits = await database().db.select().from(auditEvents);
			expect(JSON.stringify(audits)).not.toContain(secretValue);

			const applied = await applyWebsiteEnvironment(
				{
					idempotencyKey: crypto.randomUUID(),
					environmentId: env.id,
				},
				'admin',
			);
			expect(applied.environment.pendingRestart).toBe(false);
			expect(applied.operation.type).toBe('git_deploy');

			const [opRow] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, applied.operation.id));
			const sealed = unseal(opRow!.payload!) as {
				request: { spec: { env_vars: Record<string, string>; branch: string } };
			};
			expect(sealed.request.spec.env_vars.BILLING_KEY).toBe(secretValue);
			expect(sealed.request.spec.env_vars.LOG_LEVEL).toBe('info');
			expect(sealed.request.spec.branch).toBe('release');

			// Mutating or deleting a variable flips pendingRestart back to true
			await deleteEnvironmentVariable(plainVar.id, 'admin');
			const afterDelete = await listWebsiteEnvironments(created.website.id);
			expect(afterDelete[0]?.pendingRestart).toBe(true);
			expect(afterDelete[0]?.variables).toHaveLength(1);
		} finally {
			await closeDatabase().catch(() => undefined);
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
