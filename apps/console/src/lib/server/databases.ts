import '@tanstack/react-start/server-only';
import { createHash } from 'node:crypto';
import {
	databaseInstanceCommandSchema,
	databaseInstanceCreateSchema,
	databaseInstanceObservationSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { requestAgent } from './agent';
import { resolveAgentIdentity } from './agent-credentials';
import {
	decryptDatabaseCredential,
	encryptDatabaseCredential,
	generateDatabasePassword,
} from './database-credentials';
import { publicDatabaseInstance } from './database-metadata';
import { database } from './db';
import {
	auditEvents,
	databaseAssociations,
	databaseCredentials,
	databaseGrants,
	databaseInstances,
	databaseUsers,
	dockerResources,
	hostingInfrastructure,
	managedDatabases,
	operations,
	servers,
	user,
	websiteDomains,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal } from './operation-security';
import { componentId, ensureWorker, publicOperation } from './operations';

async function administrator(actor: string) {
	const [row] = await database()
		.db.select({ role: user.role })
		.from(user)
		.where(eq(user.id, actor));
	if (row?.role !== 'admin') throw new ControlError('forbidden');
}
async function instance(id: string) {
	const [row] = await database()
		.db.select()
		.from(databaseInstances)
		.where(and(eq(databaseInstances.id, id), isNull(databaseInstances.deletedAt)));
	if (!row) throw new ControlError('not_found');
	if (row.purpose !== 'hosting') throw new ControlError('forbidden');
	return row;
}
async function credentials(row: typeof databaseInstances.$inferSelect) {
	const db = database().db;
	const [admin] = await db
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, row.adminCredentialId));
	const [monitor] = await db
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, row.monitorCredentialId));
	if (!admin || !monitor) throw new ControlError('internal_error');
	return {
		admin_password: decryptDatabaseCredential(admin.envelope, row.id, 'instance_admin'),
		monitor_password: decryptDatabaseCredential(monitor.envelope, row.id, 'instance_monitor'),
	};
}
export async function listDatabaseInstances() {
	ensureWorker();
	const rows = await database()
		.db.select({
			instance: databaseInstances,
			serverName: servers.name,
			endpointRef: servers.endpointRef,
			agentIdentity: servers.agentIdentity,
		})
		.from(databaseInstances)
		.innerJoin(servers, eq(servers.id, databaseInstances.serverId))
		.where(isNull(databaseInstances.deletedAt))
		.orderBy(desc(databaseInstances.createdAt));
	if (rows.length === 0) return [];

	const instanceIds = rows.map((r) => r.instance.id);
	const monitorCredIds = [...new Set(rows.map((r) => r.instance.monitorCredentialId))];
	const { db } = database();

	const [opRows, credRows, dbRows, userRows, assocRows, grantRows] = await Promise.all([
		db
			.select()
			.from(operations)
			.where(
				and(
					inArray(operations.resourceId, instanceIds),
					eq(operations.resourceType, 'database_instance'),
					sql`${operations.type} LIKE 'database_instance_%'`,
				),
			)
			.orderBy(desc(operations.createdAt)),
		db
			.select()
			.from(databaseCredentials)
			.where(inArray(databaseCredentials.id, monitorCredIds)),
		db
			.select({
				id: managedDatabases.id,
				instanceId: managedDatabases.instanceId,
				name: managedDatabases.name,
				observedState: managedDatabases.observedState,
			})
			.from(managedDatabases)
			.where(
				and(
					inArray(managedDatabases.instanceId, instanceIds),
					isNull(managedDatabases.deletedAt),
				),
			),
		db
			.select({
				id: databaseUsers.id,
				instanceId: databaseUsers.instanceId,
				username: databaseUsers.username,
				status: databaseUsers.status,
				accountHost: databaseUsers.accountHost,
			})
			.from(databaseUsers)
			.where(
				and(
					inArray(databaseUsers.instanceId, instanceIds),
					isNull(databaseUsers.deletedAt),
				),
			),
		db
			.select({
				association: databaseAssociations,
				websiteName: websites.name,
				containerName: dockerResources.name,
				websiteState: websites.observedState,
			})
			.from(databaseAssociations)
			.leftJoin(websites, eq(websites.id, databaseAssociations.websiteId))
			.leftJoin(
				dockerResources,
				eq(dockerResources.id, databaseAssociations.containerResourceId),
			)
			.where(inArray(databaseAssociations.instanceId, instanceIds)),
		db.select().from(databaseGrants).where(inArray(databaseGrants.instanceId, instanceIds)),
	]);

	const latestOpByInstance = new Map<string, (typeof opRows)[number]>();
	for (const op of opRows) {
		if (!latestOpByInstance.has(op.resourceId)) latestOpByInstance.set(op.resourceId, op);
	}
	const credById = new Map(credRows.map((c) => [c.id, c]));
	const dbsByInstance = new Map<
		string,
		Array<{ id: string; name: string; observedState: string }>
	>();
	for (const d of dbRows) {
		const list = dbsByInstance.get(d.instanceId) ?? [];
		list.push({ id: d.id, name: d.name, observedState: d.observedState });
		dbsByInstance.set(d.instanceId, list);
	}
	const usersByInstance = new Map<
		string,
		Array<{ id: string; username: string; status: string; accountHost: string | null }>
	>();
	for (const u of userRows) {
		const list = usersByInstance.get(u.instanceId) ?? [];
		list.push({ id: u.id, username: u.username, status: u.status, accountHost: u.accountHost });
		usersByInstance.set(u.instanceId, list);
	}
	const assocsByInstance = new Map<
		string,
		Array<
			(typeof assocRows)[number]['association'] & {
				websiteDeleted: boolean;
				name: string;
			}
		>
	>();
	for (const { association, websiteState, websiteName, containerName } of assocRows) {
		const list = assocsByInstance.get(association.instanceId) ?? [];
		list.push({
			...association,
			websiteDeleted: websiteState === 'deleted',
			name: websiteName ?? containerName ?? 'Removed resource',
		});
		assocsByInstance.set(association.instanceId, list);
	}
	const grantsByInstance = new Map<string, (typeof grantRows)[number][]>();
	for (const grant of grantRows) {
		const list = grantsByInstance.get(grant.instanceId) ?? [];
		list.push(grant);
		grantsByInstance.set(grant.instanceId, list);
	}

	const { mapWithConcurrency } = await import('./concurrency');
	return mapWithConcurrency(
		rows,
		4,
		async ({ instance: row, serverName, endpointRef, agentIdentity }) => {
			const latest = latestOpByInstance.get(row.id);
			let observation = databaseInstanceObservationSchema.safeParse(latest?.result);
			let state = row.observedState;
			if (!['unknown', 'provisioning', 'deleted'].includes(row.observedState)) {
				try {
					const identity = agentIdentity ?? (await resolveAgentIdentity(endpointRef));
					const credential = credById.get(row.monitorCredentialId);
					if (!identity || !credential) throw new ControlError('agent_unavailable');
					const body = JSON.stringify({
						resource_id: row.id,
						server_identity: identity,
						monitor_password: decryptDatabaseCredential(
							credential.envelope,
							row.id,
							'instance_monitor',
						),
					});
					observation = databaseInstanceObservationSchema.safeParse(
						await requestAgent(
							endpointRef,
							'/api/v1/databases/probe',
							crypto.randomUUID(),
							process.env,
							8000,
							{ body },
						),
					);
					state = observation.success ? observation.data.state : 'unavailable';
				} catch {
					state = 'unavailable';
					observation = databaseInstanceObservationSchema.safeParse(null);
				}
			}
			return {
				...publicDatabaseInstance(row),
				observedState: state,
				serverName,
				cpuCores: row.cpuCores,
				memoryMib: row.memoryMib,
				maxConnections: row.maxConnections,
				databases: dbsByInstance.get(row.id) ?? [],
				users: usersByInstance.get(row.id) ?? [],
				associations: assocsByInstance.get(row.id) ?? [],
				grants: grantsByInstance.get(row.id) ?? [],
				observation: observation.success ? observation.data : null,
				operation: latest ? publicOperation(latest) : null,
			};
		},
	);
}
export async function createDatabaseInstance(
	value: z.infer<typeof databaseInstanceCreateSchema>,
	actor: string,
) {
	await administrator(actor);
	const input = databaseInstanceCreateSchema.parse(value),
		hash = fingerprint(input);
	const host = await server(input.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const result = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [previous] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (previous) {
			if (previous.fingerprint !== hash || previous.requestedBy !== actor)
				throw new ControlError('validation_error');
			return previous;
		}
		const id = crypto.randomUUID(),
			operationId = crypto.randomUUID(),
			adminId = crypto.randomUUID(),
			monitorId = crypto.randomUUID();
		const admin = generateDatabasePassword(),
			monitor = generateDatabasePassword();
		await tx.insert(dockerResources).values({
			id,
			serverId: host.id,
			serverIdentity: identity,
			projectId: id,
			kind: 'database_instance',
			name: input.name,
		});
		await tx.insert(databaseCredentials).values([
			{
				id: adminId,
				subjectId: id,
				purpose: 'instance_admin',
				envelope: encryptDatabaseCredential(id, 'instance_admin', admin),
			},
			{
				id: monitorId,
				subjectId: id,
				purpose: 'instance_monitor',
				envelope: encryptDatabaseCredential(id, 'instance_monitor', monitor),
			},
		]);
		await tx.insert(databaseInstances).values({
			id,
			serverId: host.id,
			name: input.name,
			engine: input.engine,
			version: input.version,
			cpuCores: input.cpu_cores,
			memoryMib: input.memory_mib,
			maxConnections: input.max_connections,
			adminCredentialId: adminId,
			monitorCredentialId: monitorId,
			observedState: 'provisioning',
		});
		const spec = {
			command: 'deploy',
			configuration: {
				engine: input.engine,
				version: input.version,
				cpu_cores: input.cpu_cores,
				memory_mib: input.memory_mib,
				max_connections: input.max_connections,
			},
			admin_password: admin,
			monitor_password: monitor,
			bootstrap_password: generateDatabasePassword(),
			acknowledge_dependencies: false,
		};
		const [operation] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'database_instance_deploy',
				resourceType: 'database_instance',
				resourceId: id,
				serverId: host.id,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal({
					id: operationId,
					resource_id: id,
					project_id: id,
					server_identity: identity,
					docker_id: null,
					request: { action: 'database_operation', spec },
				}),
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'database_instance.deploy',
			resourceType: 'database_instance',
			resourceId: id,
			result: 'Pending',
			metadata: { operationId, serverId: host.id },
		});
		return operation!;
	});
	ensureWorker();
	return publicOperation(result);
}
export async function commandDatabaseInstance(
	value: z.infer<typeof databaseInstanceCommandSchema>,
	actor: string,
) {
	await administrator(actor);
	const input = databaseInstanceCommandSchema.parse(value),
		hash = fingerprint(input),
		row = await instance(input.instanceId);
	const host = await server(row.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	if (
		['stop', 'restart', 'delete', 'resources'].includes(input.command) &&
		!input.acknowledgeDependencies
	)
		throw new ControlError('validation_error');
	const secrets = await credentials(row);
	const result = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [previous] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (previous) {
			if (previous.fingerprint !== hash || previous.requestedBy !== actor)
				throw new ControlError('validation_error');
			return previous;
		}
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, row.id),
					sql`(${operations.status} IN ('Pending','Running') OR (${operations.manualIntervention} AND ${input.command !== 'inspect'}))`,
				),
			);
		if (busy) throw new ControlError('conflict');
		if (
			input.command === 'resources' &&
			input.memoryMib !== undefined &&
			input.memoryMib < row.memoryMib
		)
			throw new ControlError('validation_error');
		if (input.command === 'delete') {
			const children = await tx
				.select({ id: managedDatabases.id })
				.from(managedDatabases)
				.where(
					and(
						eq(managedDatabases.instanceId, row.id),
						isNull(managedDatabases.deletedAt),
					),
				);
			const accounts = await tx
				.select({ id: databaseUsers.id })
				.from(databaseUsers)
				.where(and(eq(databaseUsers.instanceId, row.id), isNull(databaseUsers.deletedAt)));
			const dependencies = await tx
				.select()
				.from(databaseAssociations)
				.where(eq(databaseAssociations.instanceId, row.id));
			if (children.length || accounts.length || dependencies.length)
				throw new ControlError('conflict');
		}
		const configuration = {
			engine: row.engine,
			version: row.version,
			cpu_cores: input.cpuCores ?? row.cpuCores,
			memory_mib: input.memoryMib ?? row.memoryMib,
			max_connections: row.maxConnections,
		};
		databaseInstanceCreateSchema.parse({
			idempotencyKey: input.idempotencyKey,
			serverId: row.serverId,
			name: row.name,
			...configuration,
		});
		const id = crypto.randomUUID();
		const [operation] = await tx
			.insert(operations)
			.values({
				id,
				type: `database_instance_${input.command}`,
				resourceType: 'database_instance',
				resourceId: row.id,
				serverId: row.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal({
					id,
					resource_id: row.id,
					project_id: row.id,
					server_identity: identity,
					docker_id: null,
					request: {
						action: 'database_operation',
						spec: {
							command: input.command,
							configuration,
							...secrets,
							bootstrap_password: null,
							acknowledge_dependencies: input.acknowledgeDependencies,
						},
					},
				}),
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: `database_instance.${input.command}`,
			resourceType: 'database_instance',
			resourceId: row.id,
			result: 'Pending',
			metadata: { operationId: id, serverId: row.serverId },
		});
		return operation!;
	});
	ensureWorker();
	return publicOperation(result);
}

export async function provisionDatabase(
	value: import('zod').infer<typeof import('@syscraft/api-contract').databaseProvisionSchema>,
	actor: string,
) {
	await administrator(actor);
	const {
		databaseProvisionSchema,
		databaseIdentifierSchema,
		databaseUserCreateSchema,
		databasePermissionsSchema,
	} = await import('@syscraft/api-contract');
	const input = databaseProvisionSchema.parse(value),
		hash = fingerprint(input),
		row = await instance(input.instanceId);
	const host = await server(row.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const secrets = await credentials(row);
	const result = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [previous] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (previous) {
			if (previous.fingerprint !== hash || previous.requestedBy !== actor)
				throw new ControlError('validation_error');
			return previous;
		}
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, row.id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
				),
			);
		if (busy || row.observedState !== 'ready') throw new ControlError('conflict');
		let mutation: Record<string, unknown>;
		let transition: Record<string, unknown>;
		const account = async (id: string) => {
			const [account] = await tx
				.select()
				.from(databaseUsers)
				.where(
					and(
						eq(databaseUsers.id, id),
						eq(databaseUsers.instanceId, row.id),
						isNull(databaseUsers.deletedAt),
					),
				);
			if (!account || account.status !== 'active') throw new ControlError('not_found');
			return account;
		};
		const logical = async (id: string) => {
			const [db] = await tx
				.select()
				.from(managedDatabases)
				.where(
					and(
						eq(managedDatabases.id, id),
						eq(managedDatabases.instanceId, row.id),
						isNull(managedDatabases.deletedAt),
					),
				);
			if (!db || db.observedState !== 'ready') throw new ControlError('not_found');
			return db;
		};
		if (input.kind === 'create_user') {
			const username = databaseIdentifierSchema(row.engine).parse(input.username);
			databaseUserCreateSchema.parse({
				engine: row.engine,
				instanceId: row.id,
				idempotencyKey: input.idempotencyKey,
				username,
				...(row.engine === 'mariadb'
					? { account_host: input.host, acknowledge_wildcard: input.acknowledgeWildcard }
					: {}),
			});
			if (row.engine === 'postgres' && (input.host !== null || input.acknowledgeWildcard))
				throw new ControlError('validation_error');
			const id = crypto.randomUUID(),
				credentialId = crypto.randomUUID(),
				password = generateDatabasePassword();
			await tx.insert(databaseCredentials).values({
				id: credentialId,
				subjectId: id,
				purpose: 'application_user',
				envelope: encryptDatabaseCredential(id, 'application_user', password),
			});
			await tx.insert(databaseUsers).values({
				id,
				instanceId: row.id,
				engine: row.engine,
				username,
				accountHost: input.host,
				acknowledgeWildcard: input.acknowledgeWildcard,
				credentialId,
			});
			mutation = {
				kind: input.kind,
				id,
				username,
				host: input.host,
				acknowledge_wildcard: input.acknowledgeWildcard,
				password,
			};
			transition = { kind: input.kind, id };
		} else if (input.kind === 'create_database') {
			const name = databaseIdentifierSchema(row.engine).parse(input.name);
			if ((row.engine === 'postgres') !== Boolean(input.ownerId))
				throw new ControlError('validation_error');
			if (input.ownerId) await account(input.ownerId);
			const id = crypto.randomUUID();
			await tx.insert(managedDatabases).values({
				id,
				instanceId: row.id,
				engine: row.engine,
				name,
				ownerId: input.ownerId,
				encoding: row.engine === 'mariadb' ? 'utf8mb4' : 'UTF8',
				collation: row.engine === 'mariadb' ? 'utf8mb4_unicode_ci' : null,
				observedState: 'provisioning',
			});
			mutation = { kind: input.kind, id, name, owner_id: input.ownerId };
			transition = { kind: input.kind, id };
		} else if (input.kind === 'delete_database') {
			const db = await logical(input.databaseId);
			if (db.name !== input.confirmName) throw new ControlError('validation_error');
			const dependencies = await tx
				.select()
				.from(databaseAssociations)
				.where(eq(databaseAssociations.databaseId, db.id));
			if (dependencies.length) throw new ControlError('conflict');
			mutation = { kind: input.kind, id: db.id, name: db.name, acknowledge_no_backup: true };
			transition = { kind: input.kind, id: db.id };
		} else if (input.kind === 'delete_user' || input.kind === 'rotate_password') {
			const user = await account(input.userId);
			const associations = await tx
				.select()
				.from(databaseAssociations)
				.where(eq(databaseAssociations.instanceId, row.id));
			// Dependent application credentials require a coordinated deployment; do not break working sites.

			if (input.kind === 'delete_user') {
				if (input.confirmName !== user.username) throw new ControlError('validation_error');
				const owners = await tx
					.select()
					.from(managedDatabases)
					.where(
						and(
							eq(managedDatabases.ownerId, user.id),
							isNull(managedDatabases.deletedAt),
						),
					);
				const grants = await tx
					.select()
					.from(databaseGrants)
					.where(eq(databaseGrants.userId, user.id));
				if (owners.length || grants.length) throw new ControlError('conflict');
			}
			const password =
				input.kind === 'rotate_password' ? generateDatabasePassword() : undefined;
			mutation = {
				kind: input.kind,
				id: user.id,
				username: user.username,
				host: user.accountHost,
				acknowledge_wildcard: user.acknowledgeWildcard,
				...(password ? { password } : {}),
			};
			transition = {
				kind: input.kind,
				id: user.id,
				...(password
					? {
							envelope: encryptDatabaseCredential(
								user.id,
								'application_user',
								password,
							),
							credentialId: user.credentialId,
						}
					: {}),
			};

			if (input.kind === 'rotate_password' && password) {
				const grants = await tx
					.select()
					.from(databaseGrants)
					.where(eq(databaseGrants.userId, user.id));
				const dependent = associations.filter((a) =>
					grants.some((g) => g.databaseId === a.databaseId),
				);
				const sites = dependent.filter((a) => a.websiteId);
				if (sites.length > 1) throw new ControlError('conflict');
				if (sites[0]?.websiteId) {
					const siteId = sites[0].websiteId;
					const [site] = await tx.select().from(websites).where(eq(websites.id, siteId));
					if (
						!site ||
						componentId(site.id, 'database-user') !== user.id ||
						site.desiredState === 'deleted'
					)
						throw new ControlError('conflict');
					const [busySite] = await tx
						.select()
						.from(operations)
						.where(
							and(
								eq(operations.resourceId, site.id),
								sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
							),
						);
					if (busySite) throw new ControlError('conflict');
					const [infra] = await tx
						.select()
						.from(hostingInfrastructure)
						.where(eq(hostingInfrastructure.serverId, row.serverId));
					if (!infra) throw new ControlError('internal_error');
					const domains = await tx
						.select()
						.from(websiteDomains)
						.where(eq(websiteDomains.websiteId, site.id));
					const { websiteBody, decodeWebsiteSecrets } = await import('./websites');
					const website = websiteBody(
						site,
						identity,
						domains.map((d) => d.hostname),
						infra,
						crypto.randomUUID(),
						'configure',
						{
							id: site.id,
							idempotencyKey: input.idempotencyKey,
							command: 'configure',
							purgeData: false,
							purgeDatabase: false,
							acknowledgeNoBackup: true,
						},
					).request.spec;
					const newSecrets = {
						...decodeWebsiteSecrets(site.encryptedSecrets),
						database_password: password,
					};
					website.secrets = newSecrets;
					const { managedWebsiteDatabase } = await import('./database-websites');
					mutation.website = {
						...website,
						managed_database: await managedWebsiteDatabase(tx, site),
					};
					transition.websiteId = site.id;
					transition.websiteSecrets = seal(newSecrets);
				}
			}
		} else if (input.kind === 'detach_website') {
			const db = await logical(input.databaseId);
			const [association] = await tx
				.select()
				.from(databaseAssociations)
				.where(
					and(
						eq(databaseAssociations.databaseId, db.id),
						eq(databaseAssociations.websiteId, input.websiteId),
					),
				);
			const [site] = await tx.select().from(websites).where(eq(websites.id, input.websiteId));
			if (
				!association ||
				site?.observedState !== 'deleted' ||
				site.desiredState !== 'deleted'
			)
				throw new ControlError('conflict');
			mutation = { kind: input.kind, database_id: db.id, website_id: input.websiteId };
			transition = { kind: input.kind, databaseId: db.id, websiteId: input.websiteId };
		} else if (input.kind === 'associate') {
			const db = await logical(input.databaseId);
			const [container] = await tx
				.select()
				.from(dockerResources)
				.where(
					and(
						eq(dockerResources.id, input.containerId),
						eq(dockerResources.serverId, row.serverId),
						eq(dockerResources.kind, 'container'),
						input.detach ? undefined : isNull(dockerResources.deletedAt),
					),
				);
			if (!container) throw new ControlError('forbidden');
			mutation = {
				kind: 'associate',
				database_id: db.id,
				container_id: container.id,
				detach: input.detach,
			};
			transition = {
				kind: 'associate',
				databaseId: db.id,
				containerId: container.id,
				detach: input.detach,
				serverId: row.serverId,
				engine: row.engine,
			};
		} else {
			const db = await logical(input.databaseId),
				user = await account(input.userId),
				policy = databasePermissionsSchema.parse(input.policy);
			if (
				policy.engine !== row.engine ||
				(policy.engine === 'postgres' && policy.database_owner !== (db.ownerId === user.id))
			)
				throw new ControlError('validation_error');
			mutation = { kind: input.kind, database_id: db.id, user_id: user.id, policy };
			transition = { kind: input.kind, databaseId: db.id, userId: user.id, policy };
		}
		const id = crypto.randomUUID();
		const configuration = {
			engine: row.engine,
			version: row.version,
			cpu_cores: row.cpuCores,
			memory_mib: row.memoryMib,
			max_connections: row.maxConnections,
		};
		const body = {
			id,
			resource_id: row.id,
			project_id: row.id,
			server_identity: identity,
			docker_id: null,
			request: {
				action: 'database_operation',
				spec: {
					command: 'provision',
					configuration,
					...secrets,
					bootstrap_password: null,
					acknowledge_dependencies: false,
					mutation,
				},
			},
		};
		// Transition data lives only in the encrypted queue payload, never public operation history.
		const [job] = await tx
			.insert(operations)
			.values({
				id,
				type: `database_${input.kind}`,
				resourceType: 'database_instance',
				resourceId: row.id,
				serverId: row.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal({ ...body, controlTransition: transition }),
			})
			.returning();
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: `database.${input.kind}`,
			resourceType: 'database_instance',
			resourceId: row.id,
			result: 'Pending',
			metadata: { operationId: id, serverId: row.serverId },
		});
		return job!;
	});
	ensureWorker();
	return publicOperation(result);
}

export async function revealDatabaseCredential(id: string, reason: string, actor: string) {
	await administrator(actor);
	z.uuid().parse(id);
	z.string().trim().min(10).max(200).parse(reason);
	const [account] = await database()
		.db.select()
		.from(databaseUsers)
		.where(and(eq(databaseUsers.id, id), isNull(databaseUsers.deletedAt)));
	if (!account || account.status !== 'active') throw new ControlError('not_found');
	await instance(account.instanceId);
	const [uncertain] = await database()
		.db.select({ id: operations.id })
		.from(operations)
		.where(
			and(
				eq(operations.resourceId, account.instanceId),
				sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
			),
		);
	if (uncertain) throw new ControlError('conflict');

	const [credential] = await database()
		.db.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, account.credentialId));
	if (!credential) throw new ControlError('internal_error');
	await database()
		.db.insert(auditEvents)
		.values({
			id: crypto.randomUUID(),
			actor,
			action: 'database.credential_reveal',
			resourceType: 'database_user',
			resourceId: id,
			result: 'Succeeded',
			metadata: { instanceId: account.instanceId },
		});
	return {
		password: decryptDatabaseCredential(credential.envelope, account.id, 'application_user'),
		expiresAt: new Date(Date.now() + 30000).toISOString(),
	};
}

export async function inspectDatabaseCatalog(id: string, databaseId?: string) {
	const row = await instance(id),
		host = await server(row.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const { admin_password } = await credentials(row);
	const body = JSON.stringify({
		resource_id: row.id,
		server_identity: identity,
		admin_password,
		database_id: databaseId ?? null,
	});
	const { databaseCatalogSchema } = await import('@syscraft/api-contract');
	return databaseCatalogSchema.parse(
		await requestAgent(
			host.endpointRef,
			'/api/v1/databases/catalog',
			crypto.randomUUID(),
			process.env,
			8000,
			{ body },
		),
	);
}

export async function ensureDefaultMariaDbInstance(actorId: string) {
	const db = database().db;
	const [localHost] = await db
		.select()
		.from(servers)
		.where(eq(servers.endpointRef, 'local'))
		.limit(1);
	if (!localHost) return null;

	const [existing] = await db
		.select({ id: databaseInstances.id })
		.from(databaseInstances)
		.where(
			and(
				eq(databaseInstances.serverId, localHost.id),
				eq(databaseInstances.engine, 'mariadb'),
				eq(databaseInstances.purpose, 'hosting'),
				isNull(databaseInstances.deletedAt),
			),
		)
		.limit(1);
	if (existing) return null;

	if (!process.env.BETTER_AUTH_SECRET || !process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY) {
		return null;
	}
	if (!(await resolveAgentIdentity(localHost.endpointRef))) {
		return null;
	}

	const hex = createHash('sha256').update(`default-mariadb:${localHost.id}`).digest('hex');
	const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80)
		.toString(16)
		.padStart(2, '0');
	const idempotencyKey = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;

	return await createDatabaseInstance(
		{
			idempotencyKey,
			serverId: localHost.id,
			name: 'Default MariaDB',
			engine: 'mariadb',
			version: '11.8',
			cpu_cores: 1,
			memory_mib: 512,
			max_connections: 100,
		},
		actorId,
	);
}

export async function legacyWebsiteDatabases() {
	const { websiteObservationSchema } = await import('@syscraft/api-contract');
	const rows = await database()
		.db.select({ site: websites, serverName: servers.name })
		.from(websites)
		.innerJoin(servers, eq(servers.id, websites.serverId))
		.leftJoin(databaseAssociations, eq(databaseAssociations.websiteId, websites.id))
		.where(isNull(databaseAssociations.id));
	return rows.map(({ site, serverName }) => ({
		id: site.id,
		website: site.name,
		serverName,
		name: websiteObservationSchema.safeParse(site.observation).data?.database_name ?? null,
		username: websiteObservationSchema.safeParse(site.observation).data?.database_user ?? null,
		state: site.observedState,
	}));
}
