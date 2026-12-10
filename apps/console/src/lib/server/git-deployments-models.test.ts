import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	gitCredentialCreateSchema,
	gitDeploymentRollbackSchema,
	gitRepositoryUrlSchema,
	gitWebsiteCreateSchema,
} from '@syscraft/api-contract';
import { describe, expect, it } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { gitCredentials, user } from './db/schema';
import { decryptGitCredential, encryptGitCredential, scrubSecretsFromLog } from './git-secrets';

describe('git deployment contracts, secret encryption, and schema', () => {
	it('accepts valid public HTTPS and SSH Git URLs and rejects SSRF, local paths, and embedded credentials', () => {
		for (const valid of [
			'https://github.com/org/repo.git',
			'https://gitlab.example.org/team/project',
			'https://codeberg.org/user/site.git',
			'ssh://git@git.example.org/team/app.git',
			'git@codeberg.org:team/app.git',
		]) {
			expect(gitRepositoryUrlSchema.safeParse(valid).success, valid).toBe(true);
		}

		for (const invalid of [
			'file:///etc/passwd',
			'ext::sh -c id',
			'/var/lib/syscraft/repo.git',
			'./local/repo',
			'http://example.com/org/repo.git',
			'https://user:secret@example.com/org/repo.git',
			'https://127.0.0.1/org/repo.git',
			'https://10.0.0.5/org/repo.git',
			'https://169.254.169.254/latest/meta-data',
			'https://192.168.1.10/org/repo.git',
			'https://[::1]/org/repo.git',
			'https://localhost/org/repo.git',
			'https://gitea.local/org/repo.git',
			'git@127.0.0.1:org/repo.git',
			'--upload-pack=evil https://example.com/a/b.git',
			'https://example.com/org/../secret.git',
		]) {
			expect(gitRepositoryUrlSchema.safeParse(invalid).success, invalid).toBe(false);
		}
	});

	it('validates credentials and rollback confirmation', () => {
		expect(
			gitCredentialCreateSchema.safeParse({
				idempotencyKey: crypto.randomUUID(),
				name: 'Deploy key',
				authType: 'ssh_key',
				sshPrivateKey:
					'-----BEGIN OPENSSH PRIVATE KEY-----\nabcdef1234567890abcdef\n-----END OPENSSH PRIVATE KEY-----',
			}).success,
		).toBe(true);

		expect(
			gitCredentialCreateSchema.safeParse({
				idempotencyKey: crypto.randomUUID(),
				name: 'Bad key',
				authType: 'ssh_key',
			}).success,
		).toBe(false);

		expect(
			gitDeploymentRollbackSchema.safeParse({
				idempotencyKey: crypto.randomUUID(),
				websiteId: crypto.randomUUID(),
				deploymentId: crypto.randomUUID(),
				acknowledgeDatabaseUnchanged: false,
			}).success,
		).toBe(false);

		expect(
			gitWebsiteCreateSchema.safeParse({
				idempotencyKey: crypto.randomUUID(),
				name: 'docs-site',
				serverId: crypto.randomUUID(),
				hostname: 'docs.example.com',
				git: {
					repositoryUrl: 'https://git.example.org/org/docs.git',
					branch: 'main',
					buildStrategy: 'static',
				},
			}).success,
		).toBe(true);
	});

	it('encrypts credentials in envelope and scrubs secrets and private keys from logs', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-git-schema-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = directory;
		process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);

		try {
			const sealed = encryptGitCredential({
				authType: 'https_token',
				username: 'x-access-token',
				token: 'glpat-very-secret-token-value',
			});
			expect(sealed.envelope).not.toContain('glpat-very-secret-token-value');
			const opened = decryptGitCredential(sealed.envelope);
			expect(opened.authType).toBe('https_token');
			if (opened.authType === 'https_token') {
				expect(opened.token).toBe('glpat-very-secret-token-value');
			}

			const dirty = [
				'Cloning https://x-access-token:glpat-very-secret-token-value@git.example.org/org/app.git',
				'header auth=glpat-very-secret-token-value',
				'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=\n-----END OPENSSH PRIVATE KEY-----',
			].join('\n');
			const clean = scrubSecretsFromLog(dirty, ['glpat-very-secret-token-value']);
			expect(clean).not.toContain('glpat-very-secret-token-value');
			expect(clean).not.toContain('b3BlbnNzaC1rZXktdjE=');
			expect(clean).toContain('[REDACTED PRIVATE KEY]');

			await initializeDatabase();
			await database()
				.db.insert(user)
				.values({ id: 'admin', name: 'Admin', email: 'admin@test.example', role: 'admin' });
			await database().db.insert(gitCredentials).values({
				id: crypto.randomUUID(),
				name: 'GitLab PAT',
				authType: 'https_token',
				username: 'oauth2',
				fingerprint: sealed.fingerprint,
				envelope: sealed.envelope,
				createdBy: 'admin',
			});
		} finally {
			await closeDatabase();
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
