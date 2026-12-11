import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isValidWebsiteRelativePath, websiteFileMutationSchema } from '@syscraft/api-contract';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

const agentMock = vi.hoisted(() => ({
	agentQuery: vi.fn(),
	requestAgent: vi.fn(),
}));

vi.mock('./agent', () => agentMock);
vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { closeDatabase, database, initializeDatabase } from './db';
import { auditEvents, servers, user, websites } from './db/schema';
import { createGitWebsite } from './git-deployments';
import { listWebsiteFiles, mutateWebsiteFile, readWebsiteFile } from './website-files';

describe('control-plane website file management service and authorization', () => {
	it('rejects traversal, leading slashes, Windows separators, and oversized writes', () => {
		for (const bad of [
			'/etc/passwd',
			'../secret.txt',
			'wp-content/../../etc/passwd',
			'wp-content/./file.php',
			'foo\\bar',
			'bad\0path',
			'.',
		]) {
			expect(isValidWebsiteRelativePath(bad, false)).toBe(false);
		}
		expect(isValidWebsiteRelativePath('', true)).toBe(true);
		expect(isValidWebsiteRelativePath('', false)).toBe(false);
		expect(isValidWebsiteRelativePath('wp-content/uploads/hero.png', false)).toBe(true);

		expect(() =>
			websiteFileMutationSchema.parse({
				websiteId: crypto.randomUUID(),
				action: 'write_text',
				path: 'big.txt',
				content: 'x'.repeat(512 * 1024 + 1),
			}),
		).toThrow();
	});

	it('guards sensitive config files, denies deleted websites, and audits without logging file contents', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-webfiles-'));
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
					name: 'files-site',
					title: 'Files Site',
					description: '',
					serverId: host!.id,
					hostname: 'files-site.example.com',
					cpuCores: 1,
					memoryMib: 512,
					restartPolicy: 'unless-stopped',
					git: {
						repositoryUrl: 'https://git.example.org/org/files-site.git',
						branch: 'main',
						buildStrategy: 'static',
						rootDirectory: '.',
						buildImage: 'node:24-bookworm-slim',
						buildCommand: 'npm run build',
						outputDirectory: 'dist',
						dockerfilePath: 'Dockerfile',
						port: 8080,
					},
				},
				'admin',
			);

			agentMock.agentQuery.mockResolvedValueOnce({
				website_id: created.website.id,
				path: '',
				entries: [],
				truncated: false,
			});
			await listWebsiteFiles(created.website.id, '', 'req-1');
			expect(agentMock.agentQuery).toHaveBeenCalledWith(
				host!.endpointRef,
				`/api/v1/websites/${created.website.id}/files?op=list`,
				expect.anything(),
				'req-1',
			);

			agentMock.agentQuery.mockResolvedValueOnce({
				website_id: created.website.id,
				path: 'index.html',
				encoding: 'utf-8',
				content: '<h1>Hello</h1>',
				size: 14,
				etag: '14:1:0',
				sensitive: false,
			});
			const readRes = await readWebsiteFile(
				{ websiteId: created.website.id, path: 'index.html', download: false },
				'req-2',
			);
			expect(readRes.content).toBe('<h1>Hello</h1>');

			// Editing wp-config.php without allowSensitiveConfig is blocked before calling agent
			await expect(
				mutateWebsiteFile(
					{
						websiteId: created.website.id,
						action: 'write_text',
						path: 'wp-config.php',
						content: '<?php',
						allowSensitiveConfig: false,
					},
					'admin',
					'req-3',
				),
			).rejects.toMatchObject({ code: 'validation_error' });

			// Valid edit invokes signed agent mutation and records audit log without file contents
			agentMock.requestAgent.mockResolvedValueOnce({
				name: 'index.html',
				path: 'index.html',
				kind: 'file',
				size: 18,
				modified_at: 1700000000,
				etag: '18:1700000000:0',
				writable: true,
				sensitive: false,
			});
			const secretContent = 'PRIVATE_CONFIG_BODY_DO_NOT_AUDIT';
			await mutateWebsiteFile(
				{
					websiteId: created.website.id,
					action: 'write_text',
					path: 'index.html',
					content: secretContent,
					expectedEtag: '14:1:0',
					allowSensitiveConfig: false,
				},
				'admin',
				'req-4',
			);
			const audits = await database().db.select().from(auditEvents);
			expect(JSON.stringify(audits)).not.toContain(secretContent);
			expect(audits.some((a) => a.action === 'website.file.write_text')).toBe(true);

			// Deleted website denies access
			await database()
				.db.update(websites)
				.set({ deletedAt: new Date(), desiredState: 'deleted' })
				.where(eq(websites.id, created.website.id));
			await expect(listWebsiteFiles(created.website.id, '', 'req-5')).rejects.toMatchObject({
				code: 'not_found',
			});
		} finally {
			await closeDatabase().catch(() => undefined);
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
