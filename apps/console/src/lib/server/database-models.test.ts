import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
	databaseCreateSchema,
	databaseIdentifierSchema,
	databaseInstanceCreateSchema,
	databasePermissionPreset,
	databasePermissionsSchema,
	databaseUserCreateSchema,
} from '@syscraft/api-contract';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { expect, it } from 'vitest';
import { publicDatabase, publicDatabaseInstance, publicDatabaseUser } from './database-metadata';
import {
	databaseAssociations,
	databaseCredentials,
	databaseGrants,
	databaseInstances,
	databaseUsers,
	dockerResources,
	managedDatabases,
	servers,
} from './db/schema';

it('validates engine-specific identifiers, account scopes and least-privilege presets', () => {
	for (const engine of ['mariadb', 'postgres'] as const) {
		for (const name of [
			'root',
			'mysql',
			'postgres',
			'syscraft',
			'pg_authid',
			'syscraft_control',
			'x; DROP DATABASE syscraft',
			'A',
			'a.b',
		])
			expect(databaseIdentifierSchema(engine).safeParse(name).success).toBe(false);
		for (const preset of ['read_only', 'read_write', 'application_owner'] as const)
			expect(
				databasePermissionsSchema.safeParse(databasePermissionPreset(engine, preset))
					.success,
			).toBe(true);
	}
	expect(
		databasePermissionsSchema.safeParse({ engine: 'mariadb', privileges: ['SUPER'] }).success,
	).toBe(false);
	expect(
		databasePermissionsSchema.safeParse({ engine: 'postgres', privileges: ['SELECT'] }).success,
	).toBe(false);
	const input = {
		instanceId: crypto.randomUUID(),
		idempotencyKey: crypto.randomUUID(),
		username: 'application_user',
	};
	expect(
		databaseUserCreateSchema.safeParse({ ...input, engine: 'mariadb', account_host: '%' })
			.success,
	).toBe(false);
	expect(
		databaseUserCreateSchema.safeParse({
			...input,
			engine: 'mariadb',
			account_host: '%',
			acknowledge_wildcard: true,
		}).success,
	).toBe(true);
	expect(
		databaseUserCreateSchema.safeParse({
			...input,
			engine: 'mariadb',
			account_host: '172.20.0.0/255.255.0.0',
		}).success,
	).toBe(true);
	expect(
		databaseUserCreateSchema.safeParse({
			...input,
			engine: 'postgres',
			account_host: 'localhost',
		}).success,
	).toBe(false);
	expect(
		databaseCreateSchema.safeParse({
			engine: 'postgres',
			instanceId: input.instanceId,
			idempotencyKey: input.idempotencyKey,
			name: 'application',
			encoding: 'UTF8',
			locale: 'C.UTF-8',
		}).success,
	).toBe(false);
	expect(
		databaseInstanceCreateSchema.safeParse({
			engine: 'mariadb',
			version: '18',
			serverId: crypto.randomUUID(),
			idempotencyKey: crypto.randomUUID(),
			name: 'wrong',
			cpu_cores: 1,
			memory_mib: 512,
			max_connections: 50,
		}).success,
	).toBe(false);
});
it('migrates additively and enforces instance, engine, account and application boundaries', async () => {
	const pg = new PGlite(),
		db = drizzle(pg);
	try {
		await migrate(db, { migrationsFolder: 'drizzle' });
		const first = crypto.randomUUID(),
			second = crypto.randomUUID();
		await db.insert(servers).values([
			{ id: first, name: 'First', hostname: 'first', endpointRef: 'first' },
			{ id: second, name: 'Second', hostname: 'second', endpointRef: 'second' },
		]);
		const resource = async (serverId: string, kind = 'database_instance') => {
			const id = crypto.randomUUID();
			await db
				.insert(dockerResources)
				.values({ id, serverId, kind, name: id, projectId: id, serverIdentity: serverId });
			return id;
		};
		const credential = async (subjectId: string, purpose = 'application_user') => {
			const id = crypto.randomUUID();
			await db
				.insert(databaseCredentials)
				.values({ id, subjectId, purpose, envelope: 'encrypted-test-envelope' });
			return id;
		};
		const instance = async (serverId: string, engine: 'mariadb' | 'postgres') => {
			const id = await resource(serverId),
				admin = await credential(id, 'instance_admin'),
				monitor = await credential(id, 'instance_monitor');
			await db.insert(databaseInstances).values({
				id,
				serverId,
				engine,
				name: id,
				version: engine === 'mariadb' ? '11.8' : '18',
				cpuCores: 1,
				memoryMib: 512,
				maxConnections: 50,
				adminCredentialId: admin,
				monitorCredentialId: monitor,
			});
			return id;
		};
		const maria = await instance(first, 'mariadb'),
			postgres = await instance(first, 'postgres'),
			other = await instance(second, 'mariadb');
		const user = async (
			instanceId: string,
			engine: 'mariadb' | 'postgres',
			accountHost: string | null,
		) => {
			const id = crypto.randomUUID();
			return {
				id,
				instanceId,
				engine,
				username: 'application',
				accountHost,
				credentialId: await credential(id),
			};
		};
		const mariaUser = await user(maria, 'mariadb', '172.20.0.0/255.255.0.0'),
			pgUser = await user(postgres, 'postgres', null),
			otherUser = await user(other, 'mariadb', '172.21.0.0/255.255.0.0');
		await db.insert(databaseUsers).values([mariaUser, pgUser, otherUser]);
		await expect(
			db.insert(databaseUsers).values({ ...pgUser, id: crypto.randomUUID() }),
		).rejects.toThrow();
		await expect(
			db.insert(databaseUsers).values({
				...mariaUser,
				id: crypto.randomUUID(),
				username: 'bad',
				accountHost: '%',
			}),
		).rejects.toThrow();
		const database = {
			id: crypto.randomUUID(),
			instanceId: maria,
			engine: 'mariadb' as const,
			name: 'application',
			encoding: 'utf8mb4',
			collation: 'utf8mb4_unicode_ci',
		};
		await db.insert(managedDatabases).values(database);
		await db.insert(managedDatabases).values({
			id: crypto.randomUUID(),
			instanceId: postgres,
			engine: 'postgres',
			ownerId: pgUser.id,
			name: 'application',
			encoding: 'UTF8',
		});
		await expect(
			db.insert(managedDatabases).values({ ...database, id: crypto.randomUUID() }),
		).rejects.toThrow();
		await expect(
			db.insert(managedDatabases).values({
				...database,
				id: crypto.randomUUID(),
				name: 'bad',
				engine: 'postgres',
				ownerId: pgUser.id,
				encoding: 'UTF8',
				collation: null,
			}),
		).rejects.toThrow();
		await expect(
			db
				.insert(managedDatabases)
				.values({ ...database, id: crypto.randomUUID(), name: 'bad', collation: null }),
		).rejects.toThrow();
		await db.insert(databaseGrants).values({
			databaseId: database.id,
			userId: mariaUser.id,
			instanceId: maria,
			engine: 'mariadb',
			policy: databasePermissionPreset('mariadb', 'read_only'),
		});
		await expect(
			db.insert(databaseGrants).values({
				databaseId: database.id,
				userId: otherUser.id,
				instanceId: maria,
				engine: 'mariadb',
				policy: databasePermissionPreset('mariadb', 'read_write'),
			}),
		).rejects.toThrow();
		const app = await resource(second, 'container');
		await expect(
			db.insert(databaseAssociations).values({
				id: crypto.randomUUID(),
				databaseId: database.id,
				instanceId: maria,
				serverId: first,
				engine: 'mariadb',
				containerResourceId: app,
			}),
		).rejects.toThrow();
		for (const row of await db.select().from(databaseInstances)) {
			const dto = publicDatabaseInstance(row);
			expect(JSON.stringify(dto)).not.toContain(row.adminCredentialId);
			expect(JSON.stringify(dto)).not.toContain(row.monitorCredentialId);
		}
		for (const row of await db.select().from(databaseUsers))
			expect(JSON.stringify(publicDatabaseUser(row))).not.toContain(row.credentialId);
		for (const row of await db.select().from(managedDatabases))
			expect(publicDatabase(row).name).toBe('application');
		await expect(db.delete(databaseInstances)).rejects.toThrow();
	} finally {
		await pg.close();
	}
}, 20000);

it('upgrades Phase 5 metadata without rewriting website credentials or domain reservations', async () => {
	const pg = new PGlite(),
		db = drizzle(pg),
		directory = await mkdtemp('/tmp/syscraft-db-upgrade-');
	try {
		await mkdir(`${directory}/meta`);
		const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8'));
		journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= 3);
		await writeFile(`${directory}/meta/_journal.json`, JSON.stringify(journal));
		for (const entry of journal.entries)
			await copyFile(`drizzle/${entry.tag}.sql`, `${directory}/${entry.tag}.sql`);
		await migrate(db, { migrationsFolder: directory });
		const serverId = crypto.randomUUID(),
			websiteId = crypto.randomUUID();
		await pg.query('INSERT INTO servers(id,name,hostname,endpoint_ref) VALUES ($1,$2,$3,$4)', [
			serverId,
			'Existing host',
			'existing',
			'existing',
		]);
		await pg.query('INSERT INTO "user"(id,name,email) VALUES ($1,$2,$3)', [
			'existing-admin',
			'Admin',
			'existing@example.test',
		]);
		await pg.query(
			'INSERT INTO docker_resources(id,server_id,server_identity,project_id,kind,name) VALUES ($1,$2,$3,$4,$5,$6)',
			[websiteId, serverId, 'existing-agent', websiteId, 'website', 'Existing website'],
		);
		await pg.query(
			"INSERT INTO websites(id,name,title,primary_domain,server_id,runtime,created_by,encrypted_secrets,creation_key,creation_fingerprint) VALUES ($1,$2,$3,$4,$5,'{}',$6,$7,$8,$9)",
			[
				websiteId,
				'Existing website',
				'Existing title',
				'existing.localhost',
				serverId,
				'existing-admin',
				'unchanged-legacy-ciphertext',
				'existing-key',
				'existing-fingerprint',
			],
		);
		await pg.query(
			'INSERT INTO website_domains(hostname,website_id,"primary") VALUES ($1,$2,true)',
			['existing.localhost', websiteId],
		);
		await migrate(db, { migrationsFolder: 'drizzle' });
		const result = await pg.query<{ encrypted_secrets: string; hostname: string }>(
			'SELECT w.encrypted_secrets,d.hostname FROM websites w JOIN website_domains d ON d.website_id=w.id WHERE w.id=$1',
			[websiteId],
		);
		expect(result.rows).toEqual([
			{ encrypted_secrets: 'unchanged-legacy-ciphertext', hostname: 'existing.localhost' },
		]);
	} finally {
		await pg.close();
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
