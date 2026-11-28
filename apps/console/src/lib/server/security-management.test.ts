import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { securityPolicySchema } from '@syscraft/api-contract';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	auditEvents,
	operations,
	securityCredentials,
	securityPolicies,
	servers,
	user,
} from './db/schema';
import { unseal } from './operation-security';
import { componentId } from './operations';
import { applySecurityResult, commandSecurity } from './security-management';
import { decryptSecuritySecret } from './security-secrets';

it('requires an administrator and queues encrypted idempotent security capabilities', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-security-queue-'));
	const previous = { ...process.env };
	const globals = globalThis as typeof globalThis & {
		__sysCraftWorker?: ReturnType<typeof setInterval>;
	};
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);
	process.env.SYSCRAFT_AGENT_ID = 'security-agent';
	delete process.env.SYSCRAFT_AGENTS;
	globals.__sysCraftWorker = setInterval(() => {
		/* Manual queue inspection only. */
	}, 1000000);
	globals.__sysCraftWorker.unref();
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
		await db
			.update(operations)
			.set({ status: 'Succeeded', payload: null })
			.where(eq(operations.id, job.id));
		const rotation = {
			serverId: host!.id,
			command: 'rotate_key' as const,
			expectedRevision: 1,
			acknowledgeRestart: true as const,
			idempotencyKey: crypto.randomUUID(),
		};
		await expect(commandSecurity(rotation, 'admin')).rejects.toThrow('conflict');
		await db.insert(securityPolicies).values({
			id: componentId(host!.id, 'security-policy'),
			serverId: host!.id,
			name: 'Basic',
			configuration: securityPolicySchema.parse({
				name: 'Basic',
				remediation: true,
				appsec: 'disabled',
				failurePolicy: 'closed',
				trustedProxyNetworks: [],
			}),
			revision: 1,
			createdBy: 'admin',
		});
		const rotated = await commandSecurity(rotation, 'admin');
		const [rotationRow] = await db
			.select()
			.from(operations)
			.where(eq(operations.id, rotated.id));
		const rotationBody = unseal(rotationRow!.payload!) as {
			request: { spec: { request: { bouncer_key: string; new_bouncer_key: string } } };
		};
		const oldKey = rotationBody.request.spec.request.bouncer_key,
			newKey = rotationBody.request.spec.request.new_bouncer_key;
		expect(newKey).toHaveLength(64);
		expect(newKey).not.toBe(oldKey);
		const readKey = async () => {
			const [stored] = await db.select().from(securityCredentials);
			return decryptSecuritySecret(
				stored!.envelope,
				stored!.installationId,
				'traefik_bouncer',
			).credential;
		};
		expect(await readKey()).toBe(oldKey);
		await db.transaction((tx) =>
			applySecurityResult(tx, rotationRow!, { status: 'Failed', result: {} }),
		);
		expect(await readKey()).toBe(oldKey);
		await db.transaction((tx) =>
			applySecurityResult(tx, rotationRow!, {
				status: 'Succeeded',
				result: { security_command: 'applied' },
			}),
		);
		expect(await readKey()).toBe(newKey);
		expect(JSON.stringify(rotated)).not.toContain(newKey);
		expect(JSON.stringify(await db.select().from(auditEvents))).not.toContain(newKey);
	} finally {
		clearInterval(globals.__sysCraftWorker);
		delete globals.__sysCraftWorker;
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
