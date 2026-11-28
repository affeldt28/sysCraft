import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	websiteCommandSchema,
	websiteCreateSchema,
	websiteRuntimeSchema,
} from '@syscraft/api-contract';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { createDatabaseInstance } from './databases';
import { closeDatabase, database, initializeDatabase } from './db';
import { databaseInstances, operations, servers, user, websites } from './db/schema';
import { createWebsite, wordpressRuntime } from './websites';

it('validates controlled runtimes, domain names and PHP resource combinations', () => {
	expect(websiteRuntimeSchema.safeParse(wordpressRuntime.defaultConfiguration).success).toBe(
		true,
	);
	expect(
		websiteRuntimeSchema.safeParse({
			...wordpressRuntime.defaultConfiguration,
			php: { ...wordpressRuntime.defaultConfiguration.php, version: '5.6' },
		}).success,
	).toBe(false);
	expect(
		websiteRuntimeSchema.safeParse({
			...wordpressRuntime.defaultConfiguration,
			php: { ...wordpressRuntime.defaultConfiguration.php, memory_mib: 512 },
		}).success,
	).toBe(false);
});
it('reserves domains transactionally, encrypts credentials and makes creation idempotent', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-websites-')),
		previous = { ...process.env };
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
		const input = {
			idempotencyKey: crypto.randomUUID(),
			name: 'WordPress',
			title: 'My site',
			description: '',
			serverId: host!.id,
			hostname: 'example.localhost',
			runtime: wordpressRuntime.defaultConfiguration,
			adminUsername: 'site-owner',
			adminEmail: 'owner@example.test',
			adminPassword: 'private-password-not-stored',
			language: 'en_US' as const,
		};
		expect(
			websiteCreateSchema.safeParse({ ...input, hostname: 'https://bad.test/' }).success,
		).toBe(false);
		await expect(createWebsite(input, 'admin')).rejects.toMatchObject({
			code: 'database_instance_required',
		});
		const instanceJob = await createDatabaseInstance(
			{
				idempotencyKey: crypto.randomUUID(),
				serverId: host!.id,
				name: 'Shared MariaDB',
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
		const created = await createWebsite(input, 'admin');
		expect((await createWebsite(input, 'admin')).id).toBe(created.id);
		const jobs = await database()
			.db.select()
			.from(operations)
			.where(eq(operations.type, 'website_deploy'));
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.resourceId).toBe(created.id);
		expect(jobs[0]?.payload).not.toContain(input.adminPassword);
		expect(JSON.stringify(created)).not.toContain(input.adminPassword);
		expect((await database().db.select().from(websites))[0]?.encryptedSecrets).not.toContain(
			input.adminPassword,
		);
		await expect(
			createWebsite({ ...input, idempotencyKey: crypto.randomUUID() }, 'admin'),
		).rejects.toThrow();
		await expect(createWebsite({ ...input, title: 'changed' }, 'admin')).rejects.toThrow();
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);

it('rejects destructive, unsupported and cross-command arguments before dispatch', () => {
	const base = {
		id: crypto.randomUUID(),
		idempotencyKey: crypto.randomUUID(),
		command: 'delete',
	};
	expect(websiteCommandSchema.safeParse({ ...base, purgeData: true }).success).toBe(false);
	expect(
		websiteCommandSchema.safeParse({ ...base, purgeData: true, acknowledgeNoBackup: true })
			.success,
	).toBe(true);
	expect(
		websiteCommandSchema.safeParse({
			...base,
			command: 'start',
			purgeDatabase: true,
			acknowledgeNoBackup: true,
		}).success,
	).toBe(false);
	expect(
		websiteCommandSchema.safeParse({
			...base,
			command: 'wordpress',
			wordpressCommand: 'core_update',
			slug: 'nightly',
			acknowledgeNoBackup: true,
		}).success,
	).toBe(false);
	expect(
		websiteCommandSchema.safeParse({ ...base, command: 'wordpress', wordpressCommand: 'eval' })
			.success,
	).toBe(false);
	expect(
		websiteCommandSchema.safeParse({
			...base,
			command: 'wordpress',
			wordpressCommand: 'plugin_activate',
			slug: '../another-site',
		}).success,
	).toBe(false);
});
