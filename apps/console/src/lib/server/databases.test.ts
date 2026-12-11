import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

vi.mock('./operations', async (original) => ({
	...(await original<typeof import('./operations')>()),
	ensureWorker: vi.fn(),
}));

import { applyDatabaseTransition } from './database-transitions';
import {
	commandDatabaseInstance,
	createDatabaseInstance,
	ensureDefaultMariaDbInstance,
	listDatabaseInstances,
	provisionDatabase,
	revealDatabaseCredential,
} from './databases';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	auditEvents,
	databaseCredentials,
	databaseInstances,
	databaseUsers,
	operations,
	servers,
	user,
} from './db/schema';
import { createInitialAdmin } from './initial-admin';
import { unseal } from './operation-security';
import { agentOperationBody, cancelOperation } from './operations';

it('authorizes, encrypts, deduplicates and serializes instance operations without exposing credentials', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-instance-test-')),
		previous = { ...process.env };
	Object.assign(process.env, {
		SYSCRAFT_DEV_MANAGED: '1',
		SYSCRAFT_DEV_DATABASE: directory,
		BETTER_AUTH_SECRET: 'b'.repeat(64),
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'c'.repeat(64),
	});
	delete process.env.SYSCRAFT_AGENTS;
	try {
		await initializeDatabase();
		const db = database().db;
		await db.insert(user).values([
			{ id: 'instance-admin', name: 'Admin', email: 'admin@instance.test', role: 'admin' },
			{ id: 'instance-viewer', name: 'Viewer', email: 'viewer@instance.test', role: 'user' },
		]);
		const [host] = await db.select().from(servers);
		const input = {
			engine: 'postgres' as const,
			version: '18' as const,
			serverId: host!.id,
			idempotencyKey: crypto.randomUUID(),
			name: 'Shared PostgreSQL',
			cpu_cores: 1,
			memory_mib: 512,
			max_connections: 50,
		};
		await expect(createDatabaseInstance(input, 'instance-viewer')).rejects.toThrow();
		const created = await createDatabaseInstance(input, 'instance-admin');
		expect((await createDatabaseInstance(input, 'instance-admin')).id).toBe(created.id);
		await expect(
			createDatabaseInstance({ ...input, name: 'Changed' }, 'instance-admin'),
		).rejects.toThrow();
		const [job] = await db.select().from(operations),
			[instance] = await db.select().from(databaseInstances);
		expect(job!.payload).not.toContain('admin_password');
		const spec = (
			unseal(job!.payload!) as {
				request: { spec: { admin_password: string; monitor_password: string } };
			}
		).request.spec;
		expect(spec.admin_password).not.toBe(spec.monitor_password);
		const stored = await db.select().from(databaseCredentials);
		expect(stored).toHaveLength(2);
		expect(JSON.stringify(stored)).not.toContain(spec.admin_password);
		const listed = await listDatabaseInstances();
		expect(JSON.stringify(listed)).not.toContain(spec.admin_password);
		expect(JSON.stringify(listed)).not.toContain('CredentialId');
		await expect(
			commandDatabaseInstance(
				{
					instanceId: instance!.id,
					idempotencyKey: crypto.randomUUID(),
					command: 'stop',
					acknowledgeDependencies: true,
				},
				'instance-admin',
			),
		).rejects.toThrow();
		await db
			.update(operations)
			.set({ status: 'Succeeded', payload: null })
			.where(eq(operations.id, job!.id));
		await expect(
			commandDatabaseInstance(
				{
					instanceId: instance!.id,
					idempotencyKey: crypto.randomUUID(),
					command: 'stop',
					acknowledgeDependencies: false,
				},
				'instance-admin',
			),
		).rejects.toThrow();
		const stopped = await commandDatabaseInstance(
			{
				instanceId: instance!.id,
				idempotencyKey: crypto.randomUUID(),
				command: 'stop',
				acknowledgeDependencies: true,
			},
			'instance-admin',
		);
		expect(stopped.status).toBe('Pending');
		await db
			.update(operations)
			.set({ status: 'Succeeded', payload: null })
			.where(eq(operations.id, stopped.id));
		await db
			.update(databaseInstances)
			.set({ observedState: 'ready' })
			.where(eq(databaseInstances.id, instance!.id));
		const accountJob = await provisionDatabase(
			{
				kind: 'create_user',
				instanceId: instance!.id,
				idempotencyKey: crypto.randomUUID(),
				username: 'application_user',
				host: null,
				acknowledgeWildcard: false,
			},
			'instance-admin',
		);
		const [accountOperation] = await db
			.select()
			.from(operations)
			.where(eq(operations.id, accountJob.id));
		expect(agentOperationBody(accountOperation!.payload!)).not.toContain('controlTransition');
		const privateBody = unseal(accountOperation!.payload!) as {
			request: { spec: { mutation: { password: string } } };
		};
		const password = privateBody.request.spec.mutation.password;
		await db.transaction((tx) =>
			applyDatabaseTransition(tx, accountOperation!.payload!, true, instance!.id),
		);
		await db
			.update(operations)
			.set({ status: 'Succeeded', payload: null })
			.where(eq(operations.id, accountJob.id));
		const [applicationUser] = await db.select().from(databaseUsers);
		expect(applicationUser!.status).toBe('active');
		const revealed = await revealDatabaseCredential(
			applicationUser!.id,
			'Configure explicit application deployment',
			'instance-admin',
		);
		expect(revealed.password).toBe(password);
		await expect(
			revealDatabaseCredential(
				applicationUser!.id,
				'An unauthorized request',
				'instance-viewer',
			),
		).rejects.toThrow();
		const [before] = await db
			.select()
			.from(databaseCredentials)
			.where(eq(databaseCredentials.id, applicationUser!.credentialId));
		const rotation = await provisionDatabase(
			{
				kind: 'rotate_password',
				instanceId: instance!.id,
				idempotencyKey: crypto.randomUUID(),
				userId: applicationUser!.id,
				acknowledgeDependencies: true,
			},
			'instance-admin',
		);
		const [rotationJob] = await db
			.select()
			.from(operations)
			.where(eq(operations.id, rotation.id));
		await db.transaction((tx) =>
			applyDatabaseTransition(tx, rotationJob!.payload!, false, instance!.id),
		);
		const [unchanged] = await db
			.select()
			.from(databaseCredentials)
			.where(eq(databaseCredentials.id, applicationUser!.credentialId));
		expect(unchanged!.envelope).toBe(before!.envelope);
		await expect(
			revealDatabaseCredential(
				applicationUser!.id,
				'Credential uncertain during rotation',
				'instance-admin',
			),
		).rejects.toThrow();
		const audit = await db.select().from(auditEvents);
		expect(JSON.stringify(audit)).not.toContain(password);
		expect(audit.some((e) => e.action === 'database.credential_reveal')).toBe(true);
		await cancelOperation(rotation.id, 'instance-admin');
		expect(
			(
				await revealDatabaseCredential(
					applicationUser!.id,
					'Cancelled before any agent dispatch',
					'instance-admin',
				)
			).password,
		).toBe(password);
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);

it('deploys a single default MariaDB instance on first setup idempotently', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-default-mariadb-test-')),
		previous = { ...process.env };
	Object.assign(process.env, {
		SYSCRAFT_DEV_MANAGED: '1',
		SYSCRAFT_DEV_DATABASE: directory,
		BETTER_AUTH_SECRET: 'b'.repeat(64),
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'c'.repeat(64),
	});
	delete process.env.SYSCRAFT_AGENTS;
	try {
		const { id: adminId } = await createInitialAdmin({
			email: 'setup@example.test',
			name: 'Setup Admin',
			password: 'Strong-Setup-Password-123!',
		});
		const db = database().db;
		const instances = await db.select().from(databaseInstances);
		expect(instances).toHaveLength(1);
		expect(instances[0]).toMatchObject({
			name: 'Default MariaDB',
			engine: 'mariadb',
			version: '11.8',
			purpose: 'hosting',
		});
		const jobs = await db.select().from(operations);
		expect(jobs).toHaveLength(1);
		expect(jobs[0]).toMatchObject({
			type: 'database_instance_deploy',
			resourceId: instances[0]?.id,
		});
		expect(await ensureDefaultMariaDbInstance(adminId)).toBeNull();
		expect(await db.select().from(databaseInstances)).toHaveLength(1);
		expect(await db.select().from(operations)).toHaveLength(1);
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
