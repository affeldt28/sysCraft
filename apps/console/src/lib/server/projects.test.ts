import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { closeDatabase, database, initializeDatabase } from './db';
import { servers, user, websites } from './db/schema';
import { createProject, deleteProject, getProject, listProjects, updateProject } from './projects';
import { createWebsite, wordpressRuntime } from './websites';

it('manages domainless project subscriptions, default-nginx attachment, and safe deletion', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-projects-test-')),
		previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);
	delete process.env.SYSCRAFT_AGENTS;
	try {
		await initializeDatabase();
		const db = database().db;
		await db.insert(user).values([
			{ id: 'proj-admin', name: 'Admin', email: 'admin@projects.test', role: 'admin' },
			{ id: 'proj-user', name: 'Member', email: 'user@projects.test', role: 'user' },
		]);
		const [host] = await db.select().from(servers);

		await expect(
			createProject(
				{ name: 'Unauthorized', description: '', serverId: host!.id },
				'proj-user',
			),
		).rejects.toMatchObject({ code: 'forbidden' });

		const first = await createProject(
			{ name: 'Client Agency', description: 'Primary hosting workspace', serverId: host!.id },
			'proj-admin',
		);
		expect(first.slug).toBe('client-agency');
		expect(first.domainCount).toBe(0);
		expect(first.websites).toEqual([]);

		const second = await createProject(
			{ name: 'Client Agency', description: 'Second project same name', serverId: host!.id },
			'proj-admin',
		);
		expect(second.slug).toMatch(/^client-agency-[0-9a-f]{6}$/);

		const site = await createWebsite(
			{
				idempotencyKey: crypto.randomUUID(),
				name: 'Agency Welcome',
				title: 'Agency Welcome',
				description: '',
				serverId: host!.id,
				projectId: first.id,
				hostname: 'agency.localhost',
				language: 'en_US',
				runtime: {
					...wordpressRuntime.defaultConfiguration,
					type: 'default-nginx',
					cpu_cores: 0.5,
					memory_mib: 256,
					restart_policy: 'unless-stopped',
				},
			},
			'proj-admin',
		);

		const loaded = await getProject(first.id);
		expect(loaded.domainCount).toBe(1);
		expect(loaded.websites).toHaveLength(1);
		expect(loaded.websites[0]).toMatchObject({
			id: site.id,
			primaryDomain: 'agency.localhost',
			type: 'default-nginx',
			projectId: first.id,
		});

		const listed = await listProjects();
		expect(listed.find((entry) => entry.id === first.id)?.domainCount).toBe(1);

		const updated = await updateProject(
			{
				id: first.id,
				status: 'suspended',
				description: 'Updated notes',
				defaultPhpVersion: '8.3',
			},
			'proj-admin',
		);
		expect(updated.status).toBe('suspended');
		expect(updated.description).toBe('Updated notes');
		expect(updated.defaultPhpVersion).toBe('8.3');
		expect(
			(await updateProject({ id: first.id, defaultPhpVersion: null }, 'proj-admin'))
				.defaultPhpVersion,
		).toBeNull();

		await expect(deleteProject(first.id, 'proj-admin')).rejects.toMatchObject({
			code: 'conflict',
		});

		await db
			.update(websites)
			.set({ deletedAt: new Date(), desiredState: 'deleted' })
			.where(eq(websites.id, site.id));
		expect(await deleteProject(first.id, 'proj-admin')).toEqual({
			id: first.id,
			deleted: true,
		});
		await expect(getProject(first.id)).rejects.toMatchObject({ code: 'not_found' });
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
