import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { closeDatabase, database, initializeDatabase } from './db';
import { auditEvents, operations, securityCredentials, servers, user } from './db/schema';
import { unseal } from './operation-security';
import { commandSecurity } from './security-management';

it('requires an administrator and queues encrypted idempotent security capabilities', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ferrix-security-queue-'));
	const previous = { ...process.env };
	const globals = globalThis as typeof globalThis & {
		__ferrixWorker?: ReturnType<typeof setInterval>;
	};
	process.env.FERRIX_DEV_MANAGED = '1';
	process.env.FERRIX_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
	process.env.FERRIX_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);
	process.env.FERRIX_AGENT_ID = 'security-agent';
	delete process.env.FERRIX_AGENTS;
	globals.__ferrixWorker = setInterval(() => {
		/* Manual queue inspection only. */
	}, 1000000);
	globals.__ferrixWorker.unref();
	try {
		await initializeDatabase();
		const db = database().db;
		await db.insert(user).values([
			{ id: 'admin', name: 'Admin', email: 'admin@security.test', role: 'admin' },
			{ id: 'viewer', name: 'Viewer', email: 'viewer@security.test', role: 'viewer' },
		]);
		const [host] = await db.select().from(servers);
		const input = {
			idempotencyKey: crypto.randomUUID(),
			serverId: host!.id,
			command: 'install' as const,
		};
		await expect(commandSecurity(input, 'viewer')).rejects.toThrow('forbidden');
		const job = await commandSecurity(input, 'admin');
		expect((await commandSecurity(input, 'admin')).id).toBe(job.id);
		await expect(
			commandSecurity({ ...input, idempotencyKey: crypto.randomUUID() }, 'admin'),
		).rejects.toThrow('conflict');
		const [row] = await db.select().from(operations).where(eq(operations.id, job.id));
		const body = unseal(row!.payload!) as {
			request: { action: string; spec: { request: { bouncer_key: string } } };
		};
		expect(body.request.action).toBe('security_operation');
		expect(body.request.spec.request.bouncer_key).toHaveLength(64);
		const [credential] = await db.select().from(securityCredentials);
		expect(credential?.envelope).not.toContain(body.request.spec.request.bouncer_key);
		expect(JSON.stringify(job)).not.toContain(body.request.spec.request.bouncer_key);
		expect(JSON.stringify(await db.select().from(auditEvents))).not.toContain(
			body.request.spec.request.bouncer_key,
		);
	} finally {
		clearInterval(globals.__ferrixWorker);
		delete globals.__ferrixWorker;
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
