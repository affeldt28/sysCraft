import { createHmac, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubDeploymentSchema } from '@syscraft/api-contract';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { closeDatabase, database, initializeDatabase } from './db';
import { operations, servers, settings, user } from './db/schema';
import { beginGithub, completeGithub, drainGithubPushes, githubWebhook } from './github';
import { createWebsite, wordpressRuntime } from './websites';

it('registers an account-owned app once, encrypts its key and durably coalesces signed pushes', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-github-')),
		previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);
	process.env.BETTER_AUTH_URL = 'https://panel.example.com';
	delete process.env.SYSCRAFT_AGENTS;
	const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
		.privateKey.export({ type: 'pkcs8', format: 'pem' })
		.toString();
	const fetcher = vi.fn(async (input: string | URL | Request) => {
		const url = String(input);
		if (url.includes('/app-manifests/'))
			return Response.json({
				id: 42,
				slug: 'syscraft-test',
				pem,
				webhook_secret: 'webhook-secret',
			});
		if (url.endsWith('/app/installations/1'))
			return Response.json({ app_id: 42, suspended_at: null });
		if (url.endsWith('/access_tokens'))
			return Response.json({ token: 'ephemeral-installation-token' });
		if (url.endsWith('/repos/owner/site')) return Response.json({ id: 2 });
		throw new Error('Unexpected GitHub API call');
	});
	vi.stubGlobal('fetch', fetcher);
	try {
		await initializeDatabase();
		await database()
			.db.insert(user)
			.values({ id: 'admin', name: 'Admin', email: 'admin@test.example', role: 'admin' });
		const registration = await beginGithub('admin');
		const state = new URL(registration.action).searchParams.get('state')!;
		expect(JSON.parse(registration.manifest)).toMatchObject({
			public: false,
			default_permissions: { contents: 'read', metadata: 'read' },
		});
		await completeGithub('temporary-code', state, 'admin');
		await expect(completeGithub('temporary-code', state, 'admin')).rejects.toThrow('forbidden');
		const [stored] = await database()
			.db.select()
			.from(settings)
			.where(eq(settings.key, 'github-app'));
		expect(JSON.stringify(stored?.value)).not.toContain('PRIVATE KEY');
		const [host] = await database().db.select().from(servers);
		const site = await createWebsite(
			{
				idempotencyKey: crypto.randomUUID(),
				name: 'Static',
				title: 'Static',
				description: '',
				serverId: host!.id,
				hostname: 'static.localhost',
				language: 'en_US',
				runtime: {
					...wordpressRuntime.defaultConfiguration,
					type: 'github-static',
					github: githubDeploymentSchema.parse({
						installation_id: 1,
						repository_id: 2,
						repository: 'owner/site',
						branch: 'main',
					}),
				},
			},
			'admin',
		);
		expect(JSON.stringify(site)).not.toContain('ephemeral-installation-token');
		const push = async (delivery: string) => {
			const raw = JSON.stringify({
				repository: { id: 2 },
				installation: { id: 1 },
				ref: 'refs/heads/main',
				deleted: false,
			});
			return githubWebhook(
				new Request('https://panel.example.com/api/github/webhook', {
					method: 'POST',
					body: raw,
					headers: {
						'x-github-event': 'push',
						'x-github-delivery': delivery,
						'x-hub-signature-256': `sha256=${createHmac('sha256', 'webhook-secret').update(raw).digest('hex')}`,
					},
				}),
			);
		};
		expect((await push('first')).status).toBe(202);
		expect((await push('latest')).status).toBe(202);
		await drainGithubPushes(); // Initial provisioning still owns the website.
		expect(
			await database()
				.db.select()
				.from(settings)
				.where(eq(settings.key, `github-push:${site.id}`)),
		).toHaveLength(1);
		expect(await database().db.select().from(operations)).toHaveLength(1);
		await database().db.update(operations).set({ status: 'Succeeded' });
		await drainGithubPushes();
		expect(
			await database()
				.db.select()
				.from(settings)
				.where(eq(settings.key, `github-push:${site.id}`)),
		).toHaveLength(0);
		expect(await database().db.select().from(operations)).toHaveLength(2);
		expect((await push('latest')).status).toBe(202);
		await database().db.update(operations).set({ status: 'Succeeded' });
		await drainGithubPushes();
		expect(await database().db.select().from(operations)).toHaveLength(2);
	} finally {
		vi.unstubAllGlobals();
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
});
