import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { websiteCreateSchema, websiteRuntimeSchema } from '@ferrix/api-contract';
import { expect, it } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { servers, user, websites } from './db/schema';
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
	const directory = await mkdtemp(join(tmpdir(), 'ferrix-websites-')),
		previous = { ...process.env };
	process.env.FERRIX_DEV_MANAGED = '1';
	process.env.FERRIX_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	delete process.env.FERRIX_AGENTS;
	try {
		await initializeDatabase();
		await database()
			.db.insert(user)
			.values({ id: 'admin', name: 'Admin', email: 'admin@test.example' });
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
		const created = await createWebsite(input, 'admin');
		expect((await createWebsite(input, 'admin')).id).toBe(created.id);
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
});
