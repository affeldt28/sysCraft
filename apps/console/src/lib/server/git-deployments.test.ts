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
import { auditEvents, operations, servers, user, websiteDeployments } from './db/schema';
import {
	createGitCredential,
	createGitWebsite,
	deleteGitCredential,
	finishGitDeployment,
	listGitCredentials,
	listWebsiteDeployments,
	rollbackGitDeployment,
	triggerGitDeployment,
} from './git-deployments';
import { unseal } from './operation-security';

describe('Git deployments and rollback service', () => {
	it('encrypts Git credentials, orchestrates builds, scrubs logs, and guards rollback', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-git-deploy-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = directory;
		process.env.BETTER_AUTH_SECRET = 'd'.repeat(64);
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'e'.repeat(64);
		delete process.env.SYSCRAFT_AGENTS;

		try {
			await initializeDatabase();
			await database()
				.db.insert(user)
				.values({ id: 'admin', name: 'Admin', email: 'admin@test.example', role: 'admin' });
			const [host] = await database().db.select().from(servers);

			const tokenSecret = 'glpat-very-secret-token-value-99';
			const sshSecret =
				'-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef1234567890abcdef1234567890\n-----END OPENSSH PRIVATE KEY-----';
			const tokenCred = await createGitCredential(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'GitLab Deploy Token',
					authType: 'https_token',
					username: 'deploy-bot',
					token: tokenSecret,
				},
				'admin',
			);
			const sshCred = await createGitCredential(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'SSH Key',
					authType: 'ssh_key',
					sshPrivateKey: sshSecret,
					sshKnownHosts: 'git.example.org ssh-ed25519 AAAA',
				},
				'admin',
			);

			expect(JSON.stringify(tokenCred)).not.toContain(tokenSecret);
			expect(JSON.stringify(sshCred)).not.toContain(sshSecret);
			expect(sshCred.hasKnownHosts).toBe(true);

			const listedCreds = await listGitCredentials();
			expect(listedCreds).toHaveLength(2);
			expect(JSON.stringify(listedCreds)).not.toContain(tokenSecret);
			expect(JSON.stringify(listedCreds)).not.toContain(sshSecret);

			const auditsBefore = await database().db.select().from(auditEvents);
			expect(JSON.stringify(auditsBefore)).not.toContain(tokenSecret);
			expect(JSON.stringify(auditsBefore)).not.toContain(sshSecret);

			const envSecret = 'super-secret-api-key-value-1234';
			const created = await createGitWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'docs-app',
					title: 'Docs App',
					description: 'Documentation site',
					serverId: host!.id,
					hostname: 'docs.example.com',
					cpuCores: 1,
					memoryMib: 512,
					restartPolicy: 'unless-stopped',
					git: {
						repositoryUrl: 'https://git.example.org/org/docs.git',
						branch: 'main',
						credentialId: tokenCred.id,
						buildStrategy: 'dockerfile',
						rootDirectory: '.',
						buildImage: 'node:24-bookworm-slim',
						buildCommand: 'npm ci && npm run build',
						outputDirectory: 'dist',
						dockerfilePath: 'Dockerfile',
						port: 3000,
					},
					envVars: { API_SECRET: envSecret },
				},
				'admin',
			);

			expect(JSON.stringify(created)).not.toContain(tokenSecret);
			expect(JSON.stringify(created)).not.toContain(envSecret);
			expect(created.website.type).toBe('git-docker');
			expect(created.deployment.deploymentStatus).toBe('Pending');

			const [opRow1] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, created.operation.id));
			const payload1 = unseal(opRow1!.payload!) as {
				request: { action: string; spec: { credential: { token: string } } };
			};
			expect(payload1.request.action).toBe('git_deploy_operation');
			expect(payload1.request.spec.credential.token).toBe(tokenSecret);

			// Complete first deployment with secret leak in raw output to verify double scrubbing
			await database().db.transaction(async (tx) => {
				await finishGitDeployment(tx, opRow1!, {
					status: 'Succeeded',
					result: {
						commit_sha: '1111111abcdef1111111abcdef1111111abcdef1',
						image_tag: `syscraft-git-${created.website.id.replaceAll('-', '')}:first`,
						image_digest: 'sha256:aaaa',
						build_status: 'Succeeded',
						deployment_status: 'Succeeded',
						log_excerpt: `Built image ok; env secret leaked=${envSecret}`,
					},
				});
			});
			await database()
				.db.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, created.operation.id));

			const history1 = await listWebsiteDeployments(created.website.id);
			expect(history1).toHaveLength(1);
			expect(history1[0]!.isActive).toBe(true);
			expect(history1[0]!.commitSha).toBe('1111111abcdef1111111abcdef1111111abcdef1');
			expect(history1[0]!.logExcerpt).toContain('[REDACTED]');
			expect(history1[0]!.logExcerpt).not.toContain(envSecret);

			// Second deploy fails: active revision must remain the first succeeded deployment
			const second = await triggerGitDeployment(
				{
					idempotencyKey: crypto.randomUUID(),
					websiteId: created.website.id,
					branch: 'release',
				},
				'admin',
			);
			const [opRow2] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, second.operation.id));

			await database().db.transaction(async (tx) => {
				await finishGitDeployment(tx, opRow2!, {
					status: 'Failed',
					code: 'healthcheck_failed',
					result: {
						commit_sha: '2222222abcdef2222222abcdef2222222abcdef2',
						build_status: 'Succeeded',
						deployment_status: 'Failed',
						log_excerpt: 'Health check failed; previous active revision remains live.',
					},
				});
			});
			await database()
				.db.update(operations)
				.set({ status: 'Failed', payload: null })
				.where(eq(operations.id, second.operation.id));

			const history2 = await listWebsiteDeployments(created.website.id);
			expect(history2).toHaveLength(2);
			expect(history2.find((d) => d.id === created.deployment.id)?.isActive).toBe(true);
			expect(history2.find((d) => d.id === second.deployment.id)?.isActive).toBe(false);

			// Reject rollback targeting a failed deployment without artifact image
			await expect(
				rollbackGitDeployment(
					{
						idempotencyKey: crypto.randomUUID(),
						websiteId: created.website.id,
						deploymentId: second.deployment.id,
						acknowledgeDatabaseUnchanged: true,
					},
					'admin',
				),
			).rejects.toMatchObject({ code: 'validation_error' });

			// Rollback to first deployment succeeds and flips active deployment on completion
			const rollback = await rollbackGitDeployment(
				{
					idempotencyKey: crypto.randomUUID(),
					websiteId: created.website.id,
					deploymentId: created.deployment.id,
					acknowledgeDatabaseUnchanged: true,
				},
				'admin',
			);
			const [opRow3] = await database()
				.db.select()
				.from(operations)
				.where(eq(operations.id, rollback.operation.id));
			const payload3 = unseal(opRow3!.payload!) as {
				request: { spec: { command: string; rollback_image: string } };
			};
			expect(payload3.request.spec.command).toBe('rollback');
			expect(payload3.request.spec.rollback_image).toContain(':first');

			await database().db.transaction(async (tx) => {
				await finishGitDeployment(tx, opRow3!, {
					status: 'Succeeded',
					result: {
						commit_sha: '1111111abcdef1111111abcdef1111111abcdef1',
						image_tag: payload3.request.spec.rollback_image,
						image_digest: 'sha256:aaaa',
						build_status: 'Succeeded',
						deployment_status: 'Succeeded',
						log_excerpt: 'Rollback active',
					},
				});
			});

			const rowsAfterRollback = await database()
				.db.select()
				.from(websiteDeployments)
				.where(eq(websiteDeployments.websiteId, created.website.id));
			expect(rowsAfterRollback.filter((r) => r.isActive).map((r) => r.id)).toEqual([
				rollback.deployment.id,
			]);

			await deleteGitCredential(sshCred.id, 'admin');
			expect(await listGitCredentials()).toHaveLength(1);
		} finally {
			await closeDatabase().catch(() => undefined);
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
