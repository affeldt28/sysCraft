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

vi.mock('./agent', async (original) => ({
	...(await original<typeof import('./agent')>()),
	agentQuery: vi.fn(),
}));
vi.mock('./domain-dns', () => ({ inspectDns: vi.fn() }));

import { agentQuery } from './agent';
import { checkNextCertificate } from './certificate-monitor';
import { createDatabaseInstance } from './databases';
import { closeDatabase, database, initializeDatabase } from './db';
import {
	databaseAssociations,
	databaseInstances,
	operations,
	servers,
	user,
	websiteDomains,
	websites,
} from './db/schema';
import { inspectDns } from './domain-dns';
import { unseal } from './operation-security';
import {
	bulkUpdatePhpVersions,
	createWebsite,
	inspectWebsiteDomain,
	websiteDetails,
	websiteRouting,
	wordpressRuntime,
} from './websites';

it('validates controlled runtimes, domain names and PHP resource combinations', () => {
	expect(websiteRuntimeSchema.safeParse(wordpressRuntime.defaultConfiguration).success).toBe(
		true,
	);
	expect(
		websiteRuntimeSchema.safeParse({
			...wordpressRuntime.defaultConfiguration,
			php: { ...wordpressRuntime.defaultConfiguration.php, version: '8.4-alpine' },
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
			developmentHostname: 'development.localhost',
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
		const recorded = {
			checkedAt: new Date().toISOString(),
			observed: {
				a: { records: ['192.0.2.1'], status: 'resolved' as const },
				aaaa: { records: [], status: 'no_data' as const },
				cname: { records: [], status: 'no_data' as const },
			},
			expected: { endpoint: 'localhost', addresses: [], a: null, aaaa: null },
			matchedAddresses: [],
		};
		await expect(inspectWebsiteDomain(created.id, 'unassigned.example')).rejects.toMatchObject({
			code: 'not_found',
		});
		expect(inspectDns).not.toHaveBeenCalled();
		vi.mocked(inspectDns).mockResolvedValueOnce(recorded);
		expect(await inspectWebsiteDomain(created.id, input.hostname)).toEqual(recorded);
		expect(inspectDns).toHaveBeenCalledWith(input.hostname, host!.hostname);
		expect(
			(await websiteDetails(created.id)).domains.find((domain) => domain.primary)
				?.dnsInspection,
		).toEqual(recorded);
		vi.mocked(agentQuery).mockResolvedValueOnce({
			status: 'running',
			observation: 'available',
			routers: [
				{
					name: `site-${created.id}@file`,
					rule: 'Host(`example.localhost`)',
					status: 'enabled',
					service: `site-${created.id}`,
					entry_points: ['web'],
				},
			],
		});
		expect(await websiteRouting(created.id, 'route-request')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ hostname: input.hostname, status: 'enabled', tls: null }),
				expect.objectContaining({
					hostname: input.developmentHostname,
					status: 'missing',
					canRequestCertificate: false,
				}),
			]),
		);
		expect((await createWebsite(input, 'admin')).id).toBe(created.id);
		const publicHostname = 'syscraft-certificate.example.org';
		await database().db.insert(websiteDomains).values({
			hostname: publicHostname,
			websiteId: created.id,
			tlsRequested: true,
		});
		await database()
			.db.update(websites)
			.set({ lastDeploymentAt: new Date() })
			.where(eq(websites.id, created.id));
		vi.mocked(agentQuery).mockResolvedValueOnce({
			status: 'running',
			observation: 'available',
			routers: [
				{
					name: `site-${created.id}-tls-${publicHostname}@file`,
					rule: `Host(\`${publicHostname}\`)`,
					status: 'enabled',
					service: `site-${created.id}`,
					entry_points: ['websecure'],
					cert_resolver: 'syscraft',
				},
			],
		});
		vi.mocked(inspectDns).mockResolvedValueOnce(recorded);
		const claimedAt = new Date();
		await checkNextCertificate(claimedAt);
		const certificate = (await websiteDetails(created.id)).domains.find(
			(domain) => domain.hostname === publicHostname,
		);
		expect(certificate?.certificateInspection?.endpoints).toEqual([]);
		expect(certificate?.certificateCheckClaimedAt).toEqual(claimedAt);
		expect(certificate?.observedRouting?.tls).toBe('configured');
		const queries = vi.mocked(agentQuery).mock.calls.length;
		await checkNextCertificate(new Date(claimedAt.getTime() + 1));
		expect(vi.mocked(agentQuery)).toHaveBeenCalledTimes(queries);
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
		await database()
			.db.update(operations)
			.set({ status: 'Succeeded', payload: null })
			.where(eq(operations.resourceId, created.id));
		await database()
			.db.update(websites)
			.set({ lastDeploymentAt: new Date(), provisioningStatus: 'Succeeded' })
			.where(eq(websites.id, created.id));
		const batch = {
			idempotencyKey: crypto.randomUUID(),
			version: '8.3' as const,
			websiteIds: [created.id],
			acknowledgeDowntime: true as const,
		};
		expect(await bulkUpdatePhpVersions(batch, 'admin')).toEqual([
			expect.objectContaining({ id: created.id, status: 'queued' }),
		]);
		const [configured] = await database()
			.db.select()
			.from(operations)
			.where(eq(operations.type, 'website_configure'));
		expect(unseal(configured!.payload!)).toMatchObject({
			request: {
				spec: {
					command: 'configure',
					runtime: { php: { ...input.runtime.php, version: '8.3' } },
					acknowledge_no_backup: true,
				},
			},
		});
		expect(
			await bulkUpdatePhpVersions(
				{ ...batch, idempotencyKey: crypto.randomUUID(), version: '8.4' },
				'admin',
			),
		).toEqual([
			expect.objectContaining({ id: created.id, status: 'skipped', detail: 'conflict' }),
		]);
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

it('selects an explicit MariaDB instance for WordPress and deploys default-nginx without a database', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-websites-db-select-')),
		previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);
	delete process.env.SYSCRAFT_AGENTS;
	try {
		await initializeDatabase();
		const db = database().db;
		await db
			.insert(user)
			.values({ id: 'admin', name: 'Admin', email: 'admin@test.example', role: 'admin' });
		const [host] = await db.select().from(servers);

		const primaryJob = await createDatabaseInstance(
			{
				idempotencyKey: crypto.randomUUID(),
				serverId: host!.id,
				name: 'MariaDB Primary',
				engine: 'mariadb',
				version: '11.8',
				cpu_cores: 1,
				memory_mib: 512,
				max_connections: 50,
			},
			'admin',
		);
		const secondaryJob = await createDatabaseInstance(
			{
				idempotencyKey: crypto.randomUUID(),
				serverId: host!.id,
				name: 'MariaDB Secondary',
				engine: 'mariadb',
				version: '11.8',
				cpu_cores: 1,
				memory_mib: 512,
				max_connections: 50,
			},
			'admin',
		);
		const pgJob = await createDatabaseInstance(
			{
				idempotencyKey: crypto.randomUUID(),
				serverId: host!.id,
				name: 'Postgres App',
				engine: 'postgres',
				version: '18',
				cpu_cores: 1,
				memory_mib: 512,
				max_connections: 50,
			},
			'admin',
		);
		for (const job of [primaryJob, secondaryJob, pgJob]) {
			await db
				.update(operations)
				.set({ status: 'Succeeded', payload: null })
				.where(eq(operations.id, job.id));
			await db
				.update(databaseInstances)
				.set({ observedState: 'ready' })
				.where(eq(databaseInstances.id, job.resourceId));
		}

		const wpSite = await createWebsite(
			{
				idempotencyKey: crypto.randomUUID(),
				name: 'Custom DB WordPress',
				title: 'Custom DB Site',
				description: '',
				serverId: host!.id,
				hostname: 'wp-custom-db.localhost',
				databaseInstanceId: secondaryJob.resourceId,
				runtime: wordpressRuntime.defaultConfiguration,
				adminUsername: 'adm_custom',
				adminEmail: 'admin@test.example',
				adminPassword: 'private-password-not-stored',
				language: 'en_US',
			},
			'admin',
		);
		const [assoc] = await db
			.select()
			.from(databaseAssociations)
			.where(eq(databaseAssociations.websiteId, wpSite.id));
		expect(assoc?.instanceId).toBe(secondaryJob.resourceId);

		await expect(
			createWebsite(
				{
					idempotencyKey: crypto.randomUUID(),
					name: 'Wrong Engine Site',
					title: 'Wrong Engine Site',
					description: '',
					serverId: host!.id,
					hostname: 'wp-wrong-engine.localhost',
					databaseInstanceId: pgJob.resourceId,
					runtime: wordpressRuntime.defaultConfiguration,
					adminUsername: 'adm_wrong',
					adminEmail: 'admin@test.example',
					adminPassword: 'private-password-not-stored',
					language: 'en_US',
				},
				'admin',
			),
		).rejects.toMatchObject({ code: 'validation_error' });

		const nginxSite = await createWebsite(
			{
				idempotencyKey: crypto.randomUUID(),
				name: 'Default Welcome',
				title: 'Welcome Nginx',
				description: 'Default domain site',
				serverId: host!.id,
				hostname: 'welcome.localhost',
				language: 'en_US',
				runtime: {
					...wordpressRuntime.defaultConfiguration,
					type: 'default-nginx',
					cpu_cores: 0.5,
					memory_mib: 256,
					restart_policy: 'unless-stopped',
				},
			},
			'admin',
		);
		expect(nginxSite.type).toBe('default-nginx');
		const [nginxJob] = await db
			.select()
			.from(operations)
			.where(eq(operations.resourceId, nginxSite.id));
		const payload = unseal(nginxJob!.payload!) as {
			request: { spec: { managed_database: unknown; runtime: { type: string } } };
		};
		expect(payload.request.spec.runtime.type).toBe('default-nginx');
		expect(payload.request.spec.managed_database).toBeNull();
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
