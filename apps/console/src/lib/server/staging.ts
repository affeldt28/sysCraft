import '@tanstack/react-start/server-only';
import { createHash, randomBytes } from 'node:crypto';
import {
	type PublicStagingConfig,
	publicStagingConfigSchema,
	type StagingAccessProtection,
	type StagingCreate,
	type StagingPromote,
	type StagingSafetyConfig,
	type StagingSync,
	type StagingUpdateProtection,
	stagingCreateSchema,
	stagingPromoteSchema,
	stagingSyncSchema,
	stagingUpdateProtectionSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import { resolveAgentIdentity } from './agent-credentials';
import { decryptDatabaseCredential } from './database-credentials';
import { managedWebsiteDatabase } from './database-websites';
import { database } from './db';
import {
	auditEvents,
	backupRuns,
	databaseAssociations,
	databaseCredentials,
	databaseInstances,
	dockerResources,
	hostingInfrastructure,
	managedDatabases,
	operations,
	servers,
	websiteComponents,
	websiteDomains,
	websites,
} from './db/schema';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';
import { decodeWebsiteSecrets, publicWebsite, website, websiteBody } from './websites';

const RECENT_BACKUP_WINDOW_MS = 72 * 60 * 60 * 1000;

export const defaultStagingSafetyConfig: StagingSafetyConfig = {
	wpEnvironmentType: 'staging',
	disableOutboundMail: true,
	disableWpCron: true,
	blockIndexing: true,
	blockExternalHttp: false,
};

export function htpasswdShaEntry(username: string, password: string): string {
	if (
		!/^[a-zA-Z0-9._-]{3,48}$/.test(username) ||
		password.length < 12 ||
		password.length > 128 ||
		/[:\0\r\n]/.test(password)
	) {
		throw new ControlError('validation_error');
	}
	const digest = createHash('sha1').update(password, 'utf8').digest('base64');
	return `${username}:{SHA}${digest}`;
}

export function toAgentRouteProtection(protection: StagingAccessProtection) {
	const needsAuth = protection.mode === 'basic_auth' || protection.mode === 'basic_auth_and_ip';
	const needsIp = protection.mode === 'ip_allowlist' || protection.mode === 'basic_auth_and_ip';
	return {
		basic_auth_entry:
			needsAuth && protection.basicAuthUsername && protection.basicAuthPassword
				? htpasswdShaEntry(protection.basicAuthUsername, protection.basicAuthPassword)
				: null,
		allowed_cidrs: needsIp ? protection.allowedCidrs : [],
		block_indexing: protection.blockIndexing,
	};
}

export function toAgentStagingSafety(safety: StagingSafetyConfig) {
	return {
		block_emails: safety.disableOutboundMail,
		block_cron: safety.disableWpCron,
		block_webhooks: safety.blockExternalHttp,
		disable_indexing: safety.blockIndexing,
	};
}

export function toPublicStagingConfig(
	protection: StagingAccessProtection,
	safety: StagingSafetyConfig,
): PublicStagingConfig {
	const needsAuth = protection.mode === 'basic_auth' || protection.mode === 'basic_auth_and_ip';
	const needsIp = protection.mode === 'ip_allowlist' || protection.mode === 'basic_auth_and_ip';
	return {
		accessProtection: {
			mode: protection.mode,
			basicAuthUsername: needsAuth ? (protection.basicAuthUsername ?? null) : null,
			allowedCidrs: needsIp ? protection.allowedCidrs : [],
			blockIndexing: protection.blockIndexing,
		},
		safetyConfig: safety,
	};
}

function stagingOriginUrl(
	hostname: string,
	domains: Array<{ hostname: string; primary: boolean; tlsRequested: boolean }>,
) {
	const primary = domains.find((d) => d.primary) ?? domains[0];
	const scheme = primary?.tlsRequested ? 'https' : 'http';
	return `${scheme}://${hostname}`;
}

type Transaction = Parameters<Parameters<ReturnType<typeof database>['db']['transaction']>[0]>[0];

export async function sourceManagedDatabaseForAgent(tx: Transaction, siteId: string) {
	const [association] = await tx
		.select()
		.from(databaseAssociations)
		.where(eq(databaseAssociations.websiteId, siteId));
	if (!association) throw new ControlError('database_instance_required');
	const [instance] = await tx
		.select()
		.from(databaseInstances)
		.where(
			and(
				eq(databaseInstances.id, association.instanceId),
				isNull(databaseInstances.deletedAt),
			),
		);
	if (!instance || instance.engine !== 'mariadb') throw new ControlError('forbidden');
	const [admin] = await tx
		.select()
		.from(databaseCredentials)
		.where(eq(databaseCredentials.id, instance.adminCredentialId));
	if (!admin) throw new ControlError('internal_error');
	return {
		instance_id: instance.id,
		database_id: association.databaseId,
		admin_password: decryptDatabaseCredential(admin.envelope, instance.id, 'instance_admin'),
	};
}

async function recentProductionBackup(
	tx: Pick<Transaction, 'select'>,
	productionWebsiteId: string,
) {
	const cutoff = new Date(Date.now() - RECENT_BACKUP_WINDOW_MS);
	const [recent] = await tx
		.select({
			id: backupRuns.id,
			completedAt: backupRuns.completedAt,
		})
		.from(backupRuns)
		.where(
			and(
				eq(backupRuns.resourceId, productionWebsiteId),
				eq(backupRuns.status, 'Succeeded'),
				gte(backupRuns.completedAt, cutoff),
			),
		)
		.orderBy(desc(backupRuns.completedAt))
		.limit(1);
	return recent ?? null;
}

export async function listStagingEnvironments(websiteId: string) {
	const parent = await website(websiteId);
	const db = database().db;
	const rows = await db
		.select({
			site: websites,
			serverName: servers.name,
			databaseName: managedDatabases.name,
		})
		.from(websites)
		.innerJoin(servers, eq(servers.id, websites.serverId))
		.leftJoin(databaseAssociations, eq(databaseAssociations.websiteId, websites.id))
		.leftJoin(managedDatabases, eq(managedDatabases.id, databaseAssociations.databaseId))
		.where(
			and(
				eq(websites.sourceWebsiteId, parent.id),
				eq(websites.environmentKind, 'staging'),
				ne(websites.desiredState, 'deleted'),
				isNull(websites.deletedAt),
			),
		)
		.orderBy(desc(websites.createdAt));

	const stagingIds = rows.map((r) => r.site.id);
	const latestOpByResource = new Map<string, typeof operations.$inferSelect>();
	if (stagingIds.length > 0) {
		const opRows = await db
			.select()
			.from(operations)
			.where(inArray(operations.resourceId, stagingIds))
			.orderBy(desc(operations.createdAt));
		for (const op of opRows) {
			if (!latestOpByResource.has(op.resourceId)) {
				latestOpByResource.set(op.resourceId, op);
			}
		}
	}

	return rows.map(({ site, serverName, databaseName }) => {
		const lastOp = latestOpByResource.get(site.id);
		return {
			...publicWebsite(site),
			serverName,
			databaseName: databaseName ?? null,
			lastOperation: lastOp ? publicOperation(lastOp) : null,
		};
	});
}

export async function getStagingEnvironment(stagingId: string) {
	const staging = await website(stagingId);
	if (staging.environmentKind !== 'staging' || !staging.sourceWebsiteId) {
		throw new ControlError('not_found');
	}
	const prod = await website(staging.sourceWebsiteId);
	const db = database().db;
	const [serverRow] = await db
		.select({ name: servers.name })
		.from(servers)
		.where(eq(servers.id, staging.serverId));
	const [connection] = await db
		.select({
			id: managedDatabases.id,
			name: managedDatabases.name,
			instanceId: databaseInstances.id,
			instanceName: databaseInstances.name,
			status: managedDatabases.observedState,
		})
		.from(databaseAssociations)
		.innerJoin(managedDatabases, eq(managedDatabases.id, databaseAssociations.databaseId))
		.innerJoin(databaseInstances, eq(databaseInstances.id, databaseAssociations.instanceId))
		.where(eq(databaseAssociations.websiteId, staging.id));
	const domains = await db
		.select()
		.from(websiteDomains)
		.where(eq(websiteDomains.websiteId, staging.id));
	const components = await db
		.select()
		.from(websiteComponents)
		.where(eq(websiteComponents.websiteId, staging.id));
	const recentOps = await db
		.select()
		.from(operations)
		.where(eq(operations.resourceId, staging.id))
		.orderBy(desc(operations.createdAt))
		.limit(15);
	const backup = await recentProductionBackup(db, prod.id);

	return {
		...publicWebsite(staging),
		serverName: serverRow?.name ?? staging.serverId,
		sourceWebsite: publicWebsite(prod),
		database: connection ?? null,
		domains,
		components,
		operations: recentOps.map(publicOperation),
		hasRecentProductionBackup: Boolean(backup),
		latestProductionBackupAt: backup?.completedAt?.toISOString() ?? null,
	};
}

export async function createStagingEnvironment(value: StagingCreate, actor: string) {
	const input = stagingCreateSchema.parse(value);
	const source = await website(input.sourceWebsiteId);
	if (
		source.type !== 'wordpress' ||
		source.runtime.type !== 'wordpress' ||
		source.desiredState === 'deleted' ||
		source.deletedAt !== null ||
		source.environmentKind !== 'production' ||
		!source.lastDeploymentAt
	) {
		throw new ControlError('validation_error');
	}
	const targetServerId = input.serverId ?? source.serverId;
	if (targetServerId !== source.serverId) {
		throw new ControlError('validation_error');
	}
	const host = await server(targetServerId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');

	const sourceSecrets = decodeWebsiteSecrets(source.encryptedSecrets);
	const publicConfig = toPublicStagingConfig(input.accessProtection, input.safetyConfig);
	const hash = fingerprint(input);

	const created = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(websites)
			.where(eq(websites.creationKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.creationFingerprint !== hash || duplicate.createdBy !== actor) {
				throw new ControlError('validation_error');
			}
			const [dupOp] = await tx
				.select()
				.from(operations)
				.where(eq(operations.idempotencyKey, input.idempotencyKey));
			return {
				row: duplicate,
				operationId: dupOp?.id ?? '',
			};
		}

		const [sourceBusy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, source.id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (sourceBusy) throw new ControlError('conflict');

		const [existingDomain] = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.hostname, input.hostname));
		if (existingDomain) throw new ControlError('conflict');

		const id = crypto.randomUUID();
		await tx.insert(dockerResources).values({
			id,
			serverId: targetServerId,
			serverIdentity: identity,
			projectId: id,
			kind: 'website',
			name: input.name,
		});
		await tx
			.insert(hostingInfrastructure)
			.values({
				serverId: targetServerId,
				encryptedSecrets: seal({ database_password: randomBytes(32).toString('hex') }),
			})
			.onConflictDoNothing();

		const salts = Object.fromEntries(
			[
				'AUTH_KEY',
				'SECURE_AUTH_KEY',
				'LOGGED_IN_KEY',
				'NONCE_KEY',
				'AUTH_SALT',
				'SECURE_AUTH_SALT',
				'LOGGED_IN_SALT',
				'NONCE_SALT',
			].map((key) => [key, randomBytes(32).toString('hex')]),
		);

		const [row] = await tx
			.insert(websites)
			.values({
				id,
				name: input.name,
				type: 'wordpress',
				title: input.title ?? `${source.title} (Staging)`,
				description: `Staging environment for ${source.primaryDomain}`,
				primaryDomain: input.hostname,
				serverId: targetServerId,
				sourceWebsiteId: source.id,
				environmentKind: 'staging',
				lastSyncedAt: new Date(),
				stagingConfig: publicConfig,
				runtime: source.runtime,
				createdBy: actor,
				creationKey: input.idempotencyKey,
				creationFingerprint: hash,
				encryptedSecrets: seal({
					database_password: randomBytes(32).toString('hex'),
					admin_password:
						sourceSecrets.admin_password.length >= 16
							? sourceSecrets.admin_password
							: randomBytes(16).toString('hex'),
					admin_username: sourceSecrets.admin_username || 'owner',
					admin_email: sourceSecrets.admin_email.includes('@')
						? sourceSecrets.admin_email
						: 'owner@example.invalid',
					language: sourceSecrets.language || 'en_US',
					salts,
				}),
			})
			.returning();

		await tx.insert(websiteDomains).values({
			hostname: input.hostname,
			websiteId: id,
			primary: true,
		});

		const [infra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, targetServerId));
		if (!infra) throw new ControlError('internal_error');

		const sourceDomains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, source.id));
		const sourceDb = await sourceManagedDatabaseForAgent(tx, source.id);
		const targetDb = await managedWebsiteDatabase(tx, row!, true);
		if (!targetDb) throw new ControlError('database_instance_required');

		const [instanceBusy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, targetDb.instance_id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
				),
			);
		if (instanceBusy) throw new ControlError('conflict');

		const operationId = crypto.randomUUID();
		const body = websiteBody(row!, identity, [input.hostname], infra, operationId, 'clone');
		Object.assign(body.request.spec, {
			managed_database: targetDb,
			clone_source: {
				source_website_id: source.id,
				source_managed_database: sourceDb,
				copy_files: true,
				copy_database: true,
				source_primary_url: stagingOriginUrl(source.primaryDomain, sourceDomains),
			},
			staging_safety: toAgentStagingSafety(input.safetyConfig),
			route_protection: toAgentRouteProtection(input.accessProtection),
		});

		await tx.insert(operations).values({
			id: operationId,
			type: 'staging_create',
			resourceType: 'website',
			resourceId: id,
			serverId: targetServerId,
			requestedBy: actor,
			idempotencyKey: input.idempotencyKey,
			fingerprint: hash,
			payload: seal(body),
		});
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'staging.create',
			resourceType: 'website',
			resourceId: id,
			result: 'Pending',
			metadata: {
				sourceWebsiteId: source.id,
				serverId: targetServerId,
				hostname: input.hostname,
			},
		});
		return { row: row!, operationId };
	});

	ensureWorker();
	return {
		website: publicWebsite(created.row),
		operationId: created.operationId,
	};
}

export async function refreshStagingFromProduction(value: StagingSync, actor: string) {
	const input = stagingSyncSchema.parse(value);
	const staging = await website(input.stagingWebsiteId);
	if (
		staging.environmentKind !== 'staging' ||
		!staging.sourceWebsiteId ||
		staging.desiredState === 'deleted' ||
		staging.deletedAt !== null ||
		staging.type !== 'wordpress'
	) {
		throw new ControlError('validation_error');
	}
	const source = await website(staging.sourceWebsiteId);
	if (
		source.desiredState === 'deleted' ||
		source.deletedAt !== null ||
		source.serverId !== staging.serverId ||
		!source.lastDeploymentAt
	) {
		throw new ControlError('validation_error');
	}
	const host = await server(staging.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');

	const parsedConfig = publicStagingConfigSchema.safeParse(staging.stagingConfig);
	const safetyConfig = parsedConfig.success
		? parsedConfig.data.safetyConfig
		: defaultStagingSafetyConfig;
	const hash = fingerprint(input);

	const op = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			return duplicate;
		}
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					sql`${operations.resourceId} IN (${staging.id}, ${source.id})`,
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) throw new ControlError('conflict');

		const [infra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, staging.serverId));
		if (!infra) throw new ControlError('internal_error');

		const stagingDomains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, staging.id));
		const sourceDomains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, source.id));
		const copyFiles = input.mode !== 'database_only';
		const copyDatabase = input.mode !== 'files_only';
		const targetDb = copyDatabase ? await managedWebsiteDatabase(tx, staging) : null;
		const sourceDb = copyDatabase ? await sourceManagedDatabaseForAgent(tx, source.id) : null;
		if (copyDatabase && (!targetDb || !sourceDb)) {
			throw new ControlError('database_instance_required');
		}
		if (targetDb) {
			const [instanceBusy] = await tx
				.select()
				.from(operations)
				.where(
					and(
						eq(operations.resourceId, targetDb.instance_id),
						sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
					),
				);
			if (instanceBusy) throw new ControlError('conflict');
		}

		const hosts = [
			stagingDomains.find((d) => d.primary)?.hostname ?? staging.primaryDomain,
			...stagingDomains.filter((d) => !d.primary).map((d) => d.hostname),
		];
		const operationId = crypto.randomUUID();
		const body = websiteBody(staging, identity, hosts, infra, operationId, 'staging_refresh');
		Object.assign(body.request.spec, {
			managed_database: targetDb,
			clone_source: {
				source_website_id: source.id,
				source_managed_database: sourceDb,
				copy_files: copyFiles,
				copy_database: copyDatabase,
				source_primary_url: stagingOriginUrl(source.primaryDomain, sourceDomains),
			},
			staging_safety: toAgentStagingSafety(safetyConfig),
		});

		const [inserted] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'staging_refresh',
				resourceType: 'website',
				resourceId: staging.id,
				serverId: staging.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(body),
			})
			.returning();

		await tx
			.update(websites)
			.set({ provisioningStatus: 'Pending', updatedAt: new Date() })
			.where(eq(websites.id, staging.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'staging.refresh',
			resourceType: 'website',
			resourceId: staging.id,
			result: 'Pending',
			metadata: { sourceWebsiteId: source.id, mode: input.mode },
		});
		return inserted!;
	});

	ensureWorker();
	return publicOperation(op);
}

export async function updateStagingProtection(value: StagingUpdateProtection, actor: string) {
	const input = stagingUpdateProtectionSchema.parse(value);
	const staging = await website(input.stagingWebsiteId);
	if (
		staging.environmentKind !== 'staging' ||
		!staging.sourceWebsiteId ||
		staging.desiredState === 'deleted' ||
		staging.deletedAt !== null ||
		staging.type !== 'wordpress'
	) {
		throw new ControlError('validation_error');
	}
	const host = await server(staging.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');

	const existingConfig = publicStagingConfigSchema.safeParse(staging.stagingConfig);
	const nextSafety =
		input.safetyConfig ??
		(existingConfig.success ? existingConfig.data.safetyConfig : defaultStagingSafetyConfig);
	const nextPublicConfig = toPublicStagingConfig(input.accessProtection, nextSafety);
	const hash = fingerprint(input);

	const op = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			return duplicate;
		}
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, staging.id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) throw new ControlError('conflict');

		const [infra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, staging.serverId));
		if (!infra) throw new ControlError('internal_error');

		const stagingDomains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, staging.id));
		const hosts = [
			stagingDomains.find((d) => d.primary)?.hostname ?? staging.primaryDomain,
			...stagingDomains.filter((d) => !d.primary).map((d) => d.hostname),
		];
		const operationId = crypto.randomUUID();
		const body = websiteBody(staging, identity, hosts, infra, operationId, 'staging_protect');
		Object.assign(body.request.spec, {
			route_protection: toAgentRouteProtection(input.accessProtection),
			staging_safety: toAgentStagingSafety(nextSafety),
		});

		const [inserted] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'staging_protect',
				resourceType: 'website',
				resourceId: staging.id,
				serverId: staging.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(body),
			})
			.returning();

		await tx
			.update(websites)
			.set({
				stagingConfig: nextPublicConfig,
				updatedAt: new Date(),
			})
			.where(eq(websites.id, staging.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'staging.protect',
			resourceType: 'website',
			resourceId: staging.id,
			result: 'Pending',
			metadata: {
				mode: input.accessProtection.mode,
				blockIndexing: input.accessProtection.blockIndexing,
			},
		});
		return inserted!;
	});

	ensureWorker();
	return publicOperation(op);
}

export async function promoteStagingToProduction(value: StagingPromote, actor: string) {
	const input = stagingPromoteSchema.parse(value);
	const staging = await website(input.stagingWebsiteId);
	if (
		staging.environmentKind !== 'staging' ||
		!staging.sourceWebsiteId ||
		staging.desiredState === 'deleted' ||
		staging.deletedAt !== null ||
		staging.type !== 'wordpress'
	) {
		throw new ControlError('validation_error');
	}
	const production = await website(staging.sourceWebsiteId);
	if (
		production.desiredState === 'deleted' ||
		production.deletedAt !== null ||
		production.serverId !== staging.serverId ||
		!production.lastDeploymentAt ||
		input.confirmProductionDomain !== production.primaryDomain
	) {
		throw new ControlError('validation_error');
	}
	const host = await server(production.serverId);
	const identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');

	const hash = fingerprint(input);

	const op = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor) {
				throw new ControlError('validation_error');
			}
			return duplicate;
		}
		const recentBackup = await recentProductionBackup(tx, production.id);
		if (!recentBackup) {
			throw new ControlError('validation_error');
		}
		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					sql`${operations.resourceId} IN (${production.id}, ${staging.id})`,
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) throw new ControlError('conflict');

		const [infra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, production.serverId));
		if (!infra) throw new ControlError('internal_error');

		const prodDomains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, production.id));
		const stagingDomains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, staging.id));
		const copyFiles = input.mode !== 'database_only';
		const copyDatabase = input.mode !== 'files_only';
		const targetDb = copyDatabase ? await managedWebsiteDatabase(tx, production) : null;
		const sourceDb = copyDatabase ? await sourceManagedDatabaseForAgent(tx, staging.id) : null;
		if (copyDatabase && (!targetDb || !sourceDb)) {
			throw new ControlError('database_instance_required');
		}
		if (targetDb) {
			const [instanceBusy] = await tx
				.select()
				.from(operations)
				.where(
					and(
						eq(operations.resourceId, targetDb.instance_id),
						sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
					),
				);
			if (instanceBusy) throw new ControlError('conflict');
		}

		const hosts = [
			prodDomains.find((d) => d.primary)?.hostname ?? production.primaryDomain,
			...prodDomains.filter((d) => !d.primary).map((d) => d.hostname),
		];
		const operationId = crypto.randomUUID();
		const body = websiteBody(
			production,
			identity,
			hosts,
			infra,
			operationId,
			'staging_promote',
		);
		Object.assign(body.request.spec, {
			managed_database: targetDb,
			clone_source: {
				source_website_id: staging.id,
				source_managed_database: sourceDb,
				copy_files: copyFiles,
				copy_database: copyDatabase,
				source_primary_url: stagingOriginUrl(staging.primaryDomain, stagingDomains),
			},
		});

		const [inserted] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type: 'staging_promote',
				resourceType: 'website',
				resourceId: production.id,
				serverId: production.serverId,
				requestedBy: actor,
				idempotencyKey: input.idempotencyKey,
				fingerprint: hash,
				payload: seal(body),
			})
			.returning();

		await tx
			.update(websites)
			.set({ provisioningStatus: 'Pending', updatedAt: new Date() })
			.where(eq(websites.id, production.id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: 'staging.promote',
			resourceType: 'website',
			resourceId: production.id,
			result: 'Pending',
			metadata: {
				stagingWebsiteId: staging.id,
				mode: input.mode,
				verifiedBackupRunId: recentBackup.id,
			},
		});
		return inserted!;
	});

	ensureWorker();
	return publicOperation(op);
}
