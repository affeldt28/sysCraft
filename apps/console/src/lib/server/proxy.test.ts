import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proxyCommandSchema } from '@syscraft/api-contract';
import { expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { closeDatabase, database, initializeDatabase } from './db';
import { auditEvents, operations, servers, user } from './db/schema';
import { unseal } from './operation-security';
import { commandProxy } from './proxy';

it('restricts lifecycle capabilities and separates public and management ports', () => {
	expect(
		proxyCommandSchema.safeParse({
			serverId: crypto.randomUUID(),
			idempotencyKey: crypto.randomUUID(),
			command: 'install',
			settings: { http_port: 80, https_port: 80, access_logs: false },
		}).success,
	).toBe(false);
	expect(
		proxyCommandSchema.safeParse({
			serverId: crypto.randomUUID(),
			idempotencyKey: crypto.randomUUID(),
			command: 'restart',
			settings: { http_port: 80, https_port: 443, access_logs: false },
		}).success,
	).toBe(false);
});
it('persists an encrypted proxy operation, audits it and preserves idempotency', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-proxy-')),
		previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	delete process.env.SYSCRAFT_AGENTS;
	try {
		await initializeDatabase();
		await database()
			.db.insert(user)
			.values({ id: 'admin', name: 'Admin', email: 'admin@test.example' });
		const [server] = await database().db.select().from(servers);
		const input = {
			serverId: server!.id,
			idempotencyKey: crypto.randomUUID(),
			command: 'install' as const,
			settings: { http_port: 8080, https_port: 8443, access_logs: false },
		};
		const result = await commandProxy(input, 'admin');
		expect((await commandProxy(input, 'admin')).id).toBe(result.id);
		const jobs = await database().db.select().from(operations);
		expect(jobs).toHaveLength(1);
		expect(unseal(jobs[0]!.payload!)).toMatchObject({
			project_id: server!.id,
			request: {
				action: 'proxy_operation',
				spec: { server_id: server!.id, command: 'install' },
			},
		});
		expect(await database().db.select().from(auditEvents)).toHaveLength(1);
		await expect(
			commandProxy(
				{
					...input,
					command: 'restart',
					settings: undefined,
					idempotencyKey: crypto.randomUUID(),
				},
				'admin',
			),
		).rejects.toThrow();
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
