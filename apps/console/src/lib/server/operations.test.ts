import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({ hold: true, busy: false, sentIds: [] as string[] }));
vi.mock('./agent', () => ({
	agentQuery: async () => ({ identity: 'test-host' }),
	requestAgent: async (
		_ref: string,
		_path: string,
		_requestId: string,
		_env: unknown,
		_timeout: unknown,
		mutation: { body: string },
	) => {
		const body = JSON.parse(mutation.body);
		transport.sentIds.push(body.id);
		if (transport.busy) throw new (await import('./errors')).ControlError('conflict');
		return {
			id: body.id,
			resource_id: body.resource_id,
			status: transport.hold ? 'Running' : 'Succeeded',
			progress: transport.hold ? 25 : 100,
			code: null,
			docker_id: body.request?.action === 'website_operation' ? null : 'a'.repeat(64),
			digest: 'sha256:fixed',
			manual_intervention: false,
			fingerprint: 'fixture',
		};
	},
}));

import { closeDatabase, database, initializeDatabase } from './db';
import { dockerResources, operations, user } from './db/schema';
import { seal } from './operation-security';
import { cancelOperation, enqueue, history, tick } from './operations';

it('persists encrypted requests, rejects idempotency reuse and conflicting work, and completes leased jobs', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-operation-db-'));
	const previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
	process.env.SYSCRAFT_AGENT_ID = 'test-host';
	delete process.env.SYSCRAFT_AGENTS;
	const global = globalThis as typeof globalThis & {
		__sysCraftWorker?: ReturnType<typeof setInterval>;
		__sysCraftWorkerBusy?: boolean;
	};
	try {
		await initializeDatabase();
		const db = database().db;
		await db.insert(user).values({ id: 'admin', name: 'Admin', email: 'admin@test.local' });
		const [host] = await db.select().from((await import('./db/schema')).servers);
		const input = {
			serverId: host!.id,
			idempotencyKey: crypto.randomUUID(),
			request: {
				action: 'container_create' as const,
				config: {
					name: 'test',
					image: 'nginx:alpine',
					command: [],
					environment: { PASSWORD: 'do-not-expose' },
					ports: [],
					mounts: [],
					networks: [],
					restart_policy: 'no' as const,
					limits: { nano_cpus: 1e9, memory_bytes: 128 * 1024 * 1024 },
					healthcheck: [],
					labels: {},
				},
			},
		};
		const queued = await enqueue(input, 'admin');
		expect((await enqueue(input, 'admin')).id).toBe(queued.id);
		await expect(
			enqueue(
				{
					...input,
					request: {
						...input.request,
						config: { ...input.request.config, name: 'different' },
					},
				},
				'admin',
			),
		).rejects.toThrow();
		const [stored] = await db.select().from(operations);
		expect(stored!.payload).not.toContain('do-not-expose');
		expect(JSON.stringify(await history())).not.toContain('payload');
		await expect(
			enqueue(
				{
					serverId: host!.id,
					resourceId: queued.resourceId,
					idempotencyKey: crypto.randomUUID(),
					request: { action: 'container_stop' },
				},
				'admin',
			),
		).rejects.toThrow();
		if (global.__sysCraftWorker) {
			clearInterval(global.__sysCraftWorker);
			delete global.__sysCraftWorker;
		}
		while (global.__sysCraftWorkerBusy) await new Promise((r) => setTimeout(r, 10));
		transport.hold = false;
		await db.update(operations).set({ leaseUntil: new Date(0) });
		await tick();
		const [completed] = await db.select().from(operations);
		expect(completed!.status).toBe('Succeeded');
		expect(completed!.payload).toBeNull();
		expect((await db.select().from(dockerResources))[0]?.dockerId).toBe('a'.repeat(64));
		await expect(cancelOperation(queued.id, 'admin')).rejects.toThrow();
		global.__sysCraftWorkerBusy = true;
		try {
			const pending = await enqueue(
				{
					serverId: host!.id,
					idempotencyKey: crypto.randomUUID(),
					request: { action: 'volume_create', name: 'cancelled-volume' },
				},
				'admin',
			);
			await cancelOperation(pending.id, 'admin');
			const cancelled = (await db.select().from(operations)).find(
				(row) => row.id === pending.id,
			)!;
			expect(cancelled.status).toBe('Cancelled');
			expect(cancelled.payload).toBeNull();
		} finally {
			global.__sysCraftWorkerBusy = false;
		}

		if (global.__sysCraftWorker) {
			clearInterval(global.__sysCraftWorker);
			delete global.__sysCraftWorker;
		}
		const resourceId = crypto.randomUUID(),
			operationId = crypto.randomUUID();
		await db.insert(dockerResources).values({
			id: resourceId,
			serverId: host!.id,
			serverIdentity: 'test-host',
			projectId: resourceId,
			kind: 'website',
			name: 'Queued website',
		});
		await db.insert(operations).values({
			id: operationId,
			type: 'website_deploy',
			resourceType: 'website',
			resourceId,
			serverId: host!.id,
			requestedBy: 'admin',
			idempotencyKey: crypto.randomUUID(),
			fingerprint: 'fixture',
			payload: seal({
				id: operationId,
				resource_id: resourceId,
				request: { action: 'website_operation' },
			}),
		});
		transport.busy = true;
		transport.sentIds = [];
		for (let attempt = 0; attempt < 7; attempt++) {
			await db.update(operations).set({ leaseUntil: new Date(0) });
			await tick();
			const row = (await db.select().from(operations)).find((row) => row.id === operationId)!;
			expect(row.status).toBe('Running');
			expect(row.manualIntervention).toBe(false);
			expect(row.payload).not.toBeNull();
		}
		transport.busy = false;
		await db.update(operations).set({ leaseUntil: new Date(0) });
		await tick();
		expect(
			(await db.select().from(operations)).find((row) => row.id === operationId)?.status,
		).toBe('Succeeded');
		expect([...new Set(transport.sentIds)]).toEqual([operationId]);
	} finally {
		if (global.__sysCraftWorker) {
			clearInterval(global.__sysCraftWorker);
			delete global.__sysCraftWorker;
		}
		while (global.__sysCraftWorkerBusy) await new Promise((r) => setTimeout(r, 10));
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
