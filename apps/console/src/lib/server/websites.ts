import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import {
	bulkPhpUpdateSchema,
	proxyObservationSchema,
	publicStagingConfigSchema,
	type WebsiteCommand,
	type WebsiteCreate,
	type WebsiteEnvironmentKind,
	type WebsiteRuntime,
	websiteCommandSchema,
	websiteCreateSchema,
	websiteEnvironmentKindSchema,
	websiteObservationSchema,
} from '@syscraft/api-contract';
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agentQuery } from './agent';
import { resolveAgentIdentity } from './agent-credentials';
import { mapWithConcurrency } from './concurrency';
import { managedWebsiteDatabase } from './database-websites';
import { database } from './db';
import {
	auditEvents,
	databaseAssociations,
	databaseInstances,
	dockerResources,
	hostingInfrastructure,
	managedDatabases,
	operations,
	projects,
	servers,
	websiteComponents,
	websiteDomains,
	websites,
} from './db/schema';
import { inspectDns } from './domain-dns';
import { inspectServedTls } from './domain-tls';
import { ControlError } from './errors';
import { server } from './infrastructure';
import { fingerprint, seal, unseal } from './operation-security';
import { ensureWorker, publicOperation } from './operations';
import { assertPhpVersionRegistered } from './php-versions';

export const wordpressRuntime = {
	type: 'wordpress' as const,
	defaultConfiguration: {
		type: 'wordpress',
		version_policy: 'stable',
		php: {
			version: '8.4',
			memory_mib: 128,
			upload_mib: 64,
			execution_seconds: 60,
			opcache: true,
		},
		cpu_cores: 1,
		memory_mib: 512,
		restart_policy: 'unless-stopped',
	} satisfies WebsiteRuntime,
	components: [
		'WordPress / Apache',
		'Persistent files volume',
		'Private network',
		'Database and restricted user on shared MariaDB',
		'Hostname route on shared HTTP proxy',
	],
};
export function publicWebsite(row: typeof websites.$inferSelect) {
	const envParsed = websiteEnvironmentKindSchema.safeParse(row.environmentKind);
	const stagingParsed = publicStagingConfigSchema.safeParse(row.stagingConfig);
	return {
		id: row.id,
		name: row.name,
		type: row.type,
		title: row.title,
		description: row.description,
		primaryDomain: row.primaryDomain,
		serverId: row.serverId,
		projectId: row.projectId ?? null,
		sourceWebsiteId: row.sourceWebsiteId ?? null,
		environmentKind: (envParsed.success
			? envParsed.data
			: 'production') as WebsiteEnvironmentKind,
		lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
		stagingConfig: stagingParsed.success ? stagingParsed.data : null,
		runtime: row.runtime,
		desiredState: row.desiredState,
		observedState: row.observedState,
		provisioningStatus: row.provisioningStatus,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		lastDeploymentAt: row.lastDeploymentAt?.toISOString() ?? null,
		observation: websiteObservationSchema.safeParse(row.observation).data ?? null,
	};
}
export async function listWebsites(actorId?: string) {
	const allowedIds = actorId
		? await (await import('./rbac')).accessibleWebsiteIds(actorId, 'websites.read')
		: 'all';
	if (allowedIds !== 'all' && allowedIds.length === 0) return [];
	const rows = await database()
		.db.select({ site: websites, serverName: servers.name, endpointRef: servers.endpointRef })
		.from(websites)
		.innerJoin(servers, eq(servers.id, websites.serverId))
		.where(allowedIds === 'all' ? undefined : inArray(websites.id, allowedIds))
		.orderBy(desc(websites.createdAt));
	const states = new Map<string, z.infer<typeof websiteObservationSchema>>(),
		unavailable = new Set<string>();
	await mapWithConcurrency([...new Set(rows.map((r) => r.endpointRef))], 4, async (ref) => {
		try {
			const result = await agentQuery(
				ref,
				'/api/v1/websites',
				z.object({
					items: z
						.array(z.object({ id: z.uuid(), observation: websiteObservationSchema }))
						.max(10000),
				}),
				crypto.randomUUID(),
			);
			for (const item of result.items) states.set(`${ref}:${item.id}`, item.observation);
		} catch {
			unavailable.add(ref);
		}
	});
	return rows.map(({ site, serverName, endpointRef }) => {
		const observation = states.get(`${endpointRef}:${site.id}`);
		return {
			...publicWebsite(site),
			serverName,
			...(observation
				? { observation, observedState: observation.status }
				: unavailable.has(endpointRef)
					? { observedState: 'unavailable' }
					: {}),
		};
	});
}

export async function website(id: string) {
	const [row] = await database().db.select().from(websites).where(eq(websites.id, id));
	if (!row) throw new ControlError('not_found');
	return row;
}
export async function websiteDetails(id: string) {
	const row = await website(id);
	const [connection] = await database()
		.db.select({
			id: managedDatabases.id,
			name: managedDatabases.name,
			instanceId: databaseInstances.id,
			instanceName: databaseInstances.name,
			status: managedDatabases.observedState,
		})
		.from(databaseAssociations)
		.innerJoin(managedDatabases, eq(managedDatabases.id, databaseAssociations.databaseId))
		.innerJoin(databaseInstances, eq(databaseInstances.id, databaseAssociations.instanceId))
		.where(eq(databaseAssociations.websiteId, id));
	return {
		...publicWebsite(row),
		database: connection ?? null,
		domains: await database()
			.db.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, id)),
		components: await database()
			.db.select()
			.from(websiteComponents)
			.where(eq(websiteComponents.websiteId, id)),
	};
}
export async function websiteRouting(id: string, requestId: string) {
	const site = await website(id);
	const host = await server(site.serverId);
	const db = database().db;
	const domains = await db
		.select({ hostname: websiteDomains.hostname, observed: websiteDomains.observedRouting })
		.from(websiteDomains)
		.where(eq(websiteDomains.websiteId, id));
	const proxy = await agentQuery(
		host.endpointRef,
		`/api/v1/proxy/${host.id}`,
		proxyObservationSchema,
		requestId,
	);
	const routerName = `site-${id}`;
	const router = proxy.routers?.find((candidate) => candidate.name === `${routerName}@file`);
	const hostRules = new Set(router?.rule?.split(' || ') ?? []);
	const resolverAvailable = proxy.observation === 'available' && Boolean(proxy.acme_environment);
	const routes = domains.map(({ hostname }) => {
		const tlsRouter = proxy.routers?.find(
			(candidate) => candidate.name === `${routerName}-tls-${hostname}@file`,
		);
		const tls =
			tlsRouter?.cert_resolver === 'syscraft' &&
			tlsRouter.status === 'enabled' &&
			tlsRouter.service === routerName &&
			tlsRouter.rule === `Host(\`${hostname}\`)` &&
			tlsRouter.entry_points?.includes('websecure')
				? ('configured' as const)
				: tlsRouter
					? ('degraded' as const)
					: null;
		const redirectRouter = proxy.routers?.find(
			(candidate) => candidate.name === `${routerName}-redirect-${hostname}@file`,
		);
		const redirect =
			redirectRouter?.status === 'enabled' &&
			typeof redirectRouter.redirect_permanent === 'boolean'
				? redirectRouter.redirect_permanent
					? ('permanent' as const)
					: ('temporary' as const)
				: null;
		const domain = {
			hostname,
			tls,
			redirect,
			redirectTarget: redirect ? (redirectRouter?.redirect_target ?? null) : null,
			canRequestCertificate:
				resolverAvailable &&
				!tlsRouter &&
				!['localhost', 'local', 'test', 'invalid', 'example', 'onion', 'internal'].includes(
					hostname.split('.').at(-1) ?? '',
				),
		};
		if (proxy.status !== 'running') return { ...domain, status: proxy.status };
		if (proxy.observation !== 'available') return { ...domain, status: 'unavailable' as const };
		if (redirect) return { ...domain, status: 'enabled' as const };
		if (!router || !hostRules.has(`Host(\`${hostname}\`)`))
			return { ...domain, status: 'missing' as const };
		if (router.status !== 'enabled') return { ...domain, status: 'disabled' as const };
		if (router.service !== routerName || !router.entry_points?.includes('web'))
			return { ...domain, status: 'mismatched' as const };
		return { ...domain, status: 'enabled' as const };
	});
	await Promise.all(
		routes.map(({ hostname, status, tls }, index) => {
			const previous = domains[index]?.observed;
			if (previous?.status === status && previous.tls === tls) return;
			return db
				.update(websiteDomains)
				.set({ observedRouting: { status, tls } })
				.where(
					and(eq(websiteDomains.hostname, hostname), eq(websiteDomains.websiteId, id)),
				);
		}),
	);
	return routes;
}

export async function inspectWebsiteCertificate(id: string, hostname: string, requestId: string) {
	const routing = await websiteRouting(id, requestId);
	if (!routing.some((domain) => domain.hostname === hostname && domain.tls === 'configured'))
		throw new ControlError('validation_error');
	const host = await server((await website(id)).serverId);
	const dns = await inspectDns(hostname, host.hostname);
	return inspectServedTls(hostname, dns.matchedAddresses);
}

export async function inspectWebsiteDomain(websiteId: string, hostname: string) {
	const db = database().db;
	const match = and(
		eq(websiteDomains.websiteId, websiteId),
		eq(websiteDomains.hostname, hostname),
	);
	const [registered] = await db
		.select({ endpoint: servers.hostname })
		.from(websiteDomains)
		.innerJoin(websites, eq(websites.id, websiteDomains.websiteId))
		.innerJoin(servers, eq(servers.id, websites.serverId))
		.where(match);
	if (!registered) throw new ControlError('not_found');
	const inspection = await inspectDns(hostname, registered.endpoint);
	const [updated] = await db
		.update(websiteDomains)
		.set({ dnsInspection: inspection })
		.where(match)
		.returning();
	if (!updated) throw new ControlError('not_found');
	return inspection;
}

export function decodeWebsiteSecrets(value: string) {
	return unseal(value) as {
		database_password: string;
		admin_password: string;
		admin_username: string;
		admin_email: string;
		language: string;
		salts: Record<string, string>;
	};
}
export async function createWebsite(value: WebsiteCreate, actor: string) {
	const input = websiteCreateSchema.parse(value),
		hash = fingerprint(input),
		host = await server(input.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	const githubToken = input.runtime.github
		? await (await import('./github')).repositoryToken(input.runtime.github)
		: null;
	const created = await database().db.transaction(async (tx) => {
		await tx.execute((await import('drizzle-orm')).sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(websites)
			.where(eq(websites.creationKey, input.idempotencyKey));
		if (duplicate) {
			if (duplicate.creationFingerprint !== hash || duplicate.createdBy !== actor)
				throw new ControlError('validation_error');
			return duplicate;
		}
		return (await reserveWebsite(tx, input, actor, { identity, githubToken, hash })).row;
	});
	ensureWorker();
	return publicWebsite(created);
}

export async function reserveWebsite(
	tx: import('./backups').Transaction,
	input: WebsiteCreate,
	actor: string,
	{
		identity,
		githubToken,
		hash,
		restore,
	}: {
		identity: string;
		githubToken: string | null;
		hash: string;
		restore?: { siteId: string; source: Record<string, unknown> };
	},
) {
	if (input.runtime.type === 'wordpress' && !restore)
		await assertPhpVersionRegistered(input.runtime.php.version, tx);
	const hosts = [
		input.hostname,
		...(input.developmentHostname ? [input.developmentHostname] : []),
	];
	for (const hostname of hosts) {
		if (
			(await tx.select().from(websiteDomains).where(eq(websiteDomains.hostname, hostname)))[0]
		)
			throw new ControlError('conflict');
	}
	if (input.projectId) {
		const [project] = await tx
			.select({ id: projects.id })
			.from(projects)
			.where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)));
		if (!project) throw new ControlError('not_found');
	}
	const id = restore?.siteId ?? crypto.randomUUID();
	await tx.insert(dockerResources).values({
		id,
		serverId: input.serverId,
		serverIdentity: identity,
		projectId: id,
		kind: 'website',
		name: input.name,
	});
	await tx
		.insert(hostingInfrastructure)
		.values({
			serverId: input.serverId,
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
			type: input.runtime.type,
			title: input.title,
			description: input.description,
			primaryDomain: input.hostname,
			serverId: input.serverId,
			projectId: input.projectId ?? null,
			runtime: input.runtime,
			createdBy: actor,
			creationKey: input.idempotencyKey,
			creationFingerprint: hash,
			encryptedSecrets: seal({
				database_password: randomBytes(32).toString('hex'),
				admin_password: input.adminPassword ?? '',
				admin_username: input.adminUsername ?? '',
				admin_email: input.adminEmail ?? '',
				language: input.language,
				salts,
			}),
		})
		.returning();
	await tx.insert(websiteDomains).values(
		hosts.map((hostname) => ({
			hostname,
			websiteId: id,
			primary: hostname === input.hostname,
		})),
	);
	const [infra] = await tx
		.select()
		.from(hostingInfrastructure)
		.where(eq(hostingInfrastructure.serverId, input.serverId));
	if (!infra) throw new ControlError('internal_error');
	const operationId = crypto.randomUUID();
	await tx.insert(operations).values({
		id: operationId,
		type: 'website_deploy',
		resourceType: 'website',
		resourceId: id,
		serverId: input.serverId,
		requestedBy: actor,
		idempotencyKey: input.idempotencyKey,
		fingerprint: restore ? hash : fingerprint({ id, command: 'deploy' }),
		payload: seal({
			...websiteBody(row!, identity, hosts, infra, operationId, 'deploy'),
			request: {
				action: 'website_operation',
				spec: {
					...websiteBody(row!, identity, hosts, infra, operationId, 'deploy').request
						.spec,
					github_token: githubToken,
					restore: restore?.source,
					managed_database:
						input.runtime.type === 'wordpress'
							? await managedWebsiteDatabase(tx, row!, true, input.databaseInstanceId)
							: null,
				},
			},
		}),
	});
	await tx.insert(auditEvents).values({
		id: crypto.randomUUID(),
		actor,
		action: restore ? 'website.restore' : 'website.reserve',
		resourceType: 'website',
		resourceId: id,
		result: 'Pending',
		metadata: { serverId: input.serverId },
	});
	return { row: row!, operationId };
}

export function websiteBody(
	row: typeof websites.$inferSelect,
	identity: string,
	hostnames: string[],
	infra: typeof hostingInfrastructure.$inferSelect,
	operationId: string,
	command: string,
	options?: WebsiteCommand,
) {
	return {
		id: operationId,
		resource_id: row.id,
		project_id: row.id,
		server_identity: identity,
		docker_id: null,
		request: {
			action: 'website_operation',
			spec: {
				server_id: row.serverId,
				title: row.title,
				hostnames,
				runtime: options?.runtime ?? row.runtime,
				secrets: decodeWebsiteSecrets(row.encryptedSecrets),
				database_root_password: (
					unseal(infra.encryptedSecrets) as { database_password: string }
				).database_password,
				command,
				domain_change: options?.domainChange,
				wordpress_command: options?.wordpressCommand ?? null,
				slug: options?.slug ?? null,
				purge_data: options?.purgeData ?? false,
				purge_database: options?.purgeDatabase ?? false,
				acknowledge_no_backup: options?.acknowledgeNoBackup ?? false,
			},
		},
	};
}

async function enqueueWebsite(
	id: string,
	command: string,
	key: string,
	actor: string,
	options?: WebsiteCommand,
	expectedRevision?: Date,
) {
	const row = await website(id),
		host = await server(row.serverId),
		identity = await resolveAgentIdentity(host.endpointRef);
	if (!identity) throw new ControlError('agent_unavailable');
	if (
		row.runtime.type !== 'wordpress' &&
		(['wordpress', 'domain'].includes(command) || options?.purgeDatabase)
	)
		throw new ControlError('validation_error');
	if (options?.runtime && options.runtime.type !== row.runtime.type)
		throw new ControlError('validation_error');
	const github = (options?.runtime ?? row.runtime).github;
	const githubToken =
		github && ['deploy', 'configure'].includes(command)
			? await (await import('./github')).repositoryToken(github)
			: null;
	const input = { id, command, options },
		hash = fingerprint(input);
	const result = await database().db.transaction(async (tx) => {
		await tx.execute(sql`SELECT pg_advisory_xact_lock(4711823)`);
		const [duplicate] = await tx
			.select()
			.from(operations)
			.where(eq(operations.idempotencyKey, key));
		if (duplicate) {
			if (duplicate.fingerprint !== hash || duplicate.requestedBy !== actor)
				throw new ControlError('validation_error');
			return duplicate;
		}
		if (
			options?.runtime?.type === 'wordpress' &&
			options.runtime.php.version !== row.runtime.php.version
		) {
			await assertPhpVersionRegistered(options.runtime.php.version, tx);
		}
		if (expectedRevision) {
			const [current] = await tx
				.select({ updatedAt: websites.updatedAt })
				.from(websites)
				.where(
					and(
						eq(websites.id, id),
						isNull(websites.deletedAt),
						ne(websites.desiredState, 'deleted'),
					),
				);
			if (current?.updatedAt.getTime() !== expectedRevision.getTime())
				throw new ControlError('conflict');
		}

		const [busy] = await tx
			.select()
			.from(operations)
			.where(
				and(
					eq(operations.resourceId, id),
					sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention} = true)`,
				),
			);
		if (busy) {
			if (
				!['deploy', 'configure'].includes(command) ||
				busy.type !== `website_${command}` ||
				['Pending', 'Running'].includes(busy.status)
			)
				throw new ControlError('conflict');
			await tx
				.update(operations)
				.set({ manualIntervention: false, payload: null })
				.where(eq(operations.id, busy.id));
		}
		const [infra] = await tx
			.select()
			.from(hostingInfrastructure)
			.where(eq(hostingInfrastructure.serverId, row.serverId));
		if (!infra) throw new ControlError('internal_error');
		const domains = await tx
			.select()
			.from(websiteDomains)
			.where(eq(websiteDomains.websiteId, id));
		const domainChange = options?.domainChange;
		if (domainChange) {
			const [current] = await tx.select().from(websites).where(eq(websites.id, id));
			if (!current?.lastDeploymentAt || current.desiredState === 'deleted')
				throw new ControlError('validation_error');
			if (domainChange.action === 'set_cross_site_redirect') {
				const [target] = await tx
					.select()
					.from(websites)
					.where(eq(websites.id, domainChange.target_website_id!));
				if (
					!target?.lastDeploymentAt ||
					target.id === id ||
					target.serverId !== row.serverId ||
					target.desiredState !== 'running'
				)
					throw new ControlError('validation_error');
			}
			if (domainChange.action === 'add') {
				if (domains.length >= 50) throw new ControlError('validation_error');
				const [reservation] = await tx
					.insert(websiteDomains)
					.values({ hostname: domainChange.hostname, websiteId: id })
					.onConflictDoNothing()
					.returning();
				if (!reservation) throw new ControlError('conflict');
			} else if (
				!domains.some((domain) => {
					if (domain.hostname !== domainChange.hostname) return false;
					if (['use_https', 'use_http'].includes(domainChange.action))
						return domain.primary;
					return (
						!domain.primary ||
						['request_certificate', 'disable_tls'].includes(domainChange.action)
					);
				})
			) {
				throw new ControlError('validation_error');
			}
		}
		const operationId = crypto.randomUUID();
		const body = websiteBody(
			row,
			identity,
			[
				domains.find((d) => d.primary)?.hostname ?? row.primaryDomain,
				...domains.filter((d) => !d.primary).map((d) => d.hostname),
			],
			infra,
			operationId,
			command,
			options,
		);
		const managed =
			row.runtime.type === 'wordpress' ? await managedWebsiteDatabase(tx, row) : null;

		if (managed) {
			const [instanceBusy] = await tx
				.select()
				.from(operations)
				.where(
					and(
						eq(operations.resourceId, managed.instance_id),
						sql`(${operations.status} IN ('Pending','Running') OR ${operations.manualIntervention})`,
					),
				);
			if (instanceBusy) throw new ControlError('conflict');
		}
		if (managed && options?.purgeDatabase) throw new ControlError('validation_error');
		Object.assign(body.request.spec, { managed_database: managed, github_token: githubToken });
		const [operation] = await tx
			.insert(operations)
			.values({
				id: operationId,
				type:
					command === 'wordpress'
						? `website_wordpress_${options?.wordpressCommand}`
						: `website_${command}`,
				resourceType: 'website',
				resourceId: id,
				serverId: row.serverId,
				requestedBy: actor,
				idempotencyKey: key,
				fingerprint: hash,
				payload: seal(body),
			})
			.returning();
		await tx
			.update(websites)
			.set({
				provisioningStatus: 'Pending',
				updatedAt: new Date(),
				...(command === 'configure' && options?.runtime
					? { runtime: options.runtime }
					: {}),
				...(command === 'stop'
					? { desiredState: 'stopped' }
					: ['deploy', 'start', 'restart'].includes(command)
						? { desiredState: 'running' }
						: command === 'delete'
							? { desiredState: 'deleted' }
							: {}),
			})
			.where(eq(websites.id, id));
		await tx.insert(auditEvents).values({
			id: crypto.randomUUID(),
			actor,
			action: `website.${command}`,
			resourceType: 'website',
			resourceId: id,
			result: 'Pending',
			metadata: {
				operationId,
				serverId: row.serverId,
				...(domainChange
					? { domainAction: domainChange.action, hostname: domainChange.hostname }
					: {}),
				...(command === 'wordpress'
					? { wordpressCommand: options?.wordpressCommand, slug: options?.slug }
					: {}),
				...(command === 'configure'
					? { acknowledgeNoBackup: options?.acknowledgeNoBackup }
					: {}),
				...(command === 'delete'
					? { purgeData: options?.purgeData, purgeDatabase: options?.purgeDatabase }
					: {}),
			},
		});
		return operation!;
	});
	ensureWorker();
	return publicOperation(result);
}
export async function commandWebsite(value: WebsiteCommand, actor: string) {
	const input = websiteCommandSchema.parse(value);
	if (input.command === 'retry') {
		const [last] = await database()
			.db.select()
			.from(operations)
			.where(eq(operations.resourceId, input.id))
			.orderBy(desc(operations.createdAt))
			.limit(1);
		if (
			!last ||
			last.type !== 'website_deploy' ||
			!['Failed', 'Interrupted', 'Cancelled'].includes(last.status)
		)
			throw new ControlError('validation_error');
	}
	return enqueueWebsite(
		input.id,
		['retry', 'redeploy'].includes(input.command) ? 'deploy' : input.command,
		input.idempotencyKey,
		actor,
		input,
	);
}
export async function refreshWebsite(id: string, requestId: string) {
	const row = await website(id),
		host = await server(row.serverId);
	let observationError: string | null = null;
	try {
		const observation = await (await import('./agent')).agentQuery(
			host.endpointRef,
			`/api/v1/websites/${id}`,
			websiteObservationSchema,
			requestId,
		);
		await database()
			.db.update(websites)
			.set({ observation, observedState: observation.status, updatedAt: new Date() })
			.where(eq(websites.id, id));
	} catch (error) {
		if (!(error instanceof ControlError)) throw error;
		if (error.code !== 'not_found') {
			if (
				!['agent_unavailable', 'docker_unavailable', 'request_timeout'].includes(error.code)
			)
				throw error;
			observationError = error.code;
		}
	}
	const details = await websiteDetails(id);
	return {
		...details,
		observationError,
		...(observationError ? { observedState: 'unavailable' } : {}),
	};
}

export async function bulkUpdatePhpVersions(
	value: z.infer<typeof bulkPhpUpdateSchema>,
	actor: string,
) {
	const input = bulkPhpUpdateSchema.parse(value);
	await assertPhpVersionRegistered(input.version);
	const sites = await database()
		.db.select()
		.from(websites)
		.where(
			and(
				eq(websites.type, 'wordpress'),
				isNull(websites.deletedAt),
				ne(websites.desiredState, 'deleted'),
				isNotNull(websites.lastDeploymentAt),
				input.websiteIds ? inArray(websites.id, input.websiteIds) : undefined,
			),
		);
	const results: {
		id: string;
		name: string;
		status: 'queued' | 'unchanged' | 'skipped';
		detail?: string;
	}[] = [];
	for (const site of sites) {
		const observed = websiteObservationSchema.safeParse(site.observation).data;
		if (
			site.runtime.php.version === input.version &&
			(!observed?.runtime || observed.runtime.php.version === input.version) &&
			!['Failed', 'Interrupted'].includes(site.provisioningStatus)
		) {
			results.push({ id: site.id, name: site.name, status: 'unchanged' });
			continue;
		}
		try {
			const operation = await enqueueWebsite(
				site.id,
				'configure',
				`${input.idempotencyKey}:${site.id}`,
				actor,
				{
					id: site.id,
					idempotencyKey: input.idempotencyKey,
					command: 'configure',
					runtime: {
						...site.runtime,
						php: { ...site.runtime.php, version: input.version },
					},
					acknowledgeNoBackup: true,
					purgeData: false,
					purgeDatabase: false,
				},
				site.updatedAt,
			);
			results.push({ id: site.id, name: site.name, status: 'queued', detail: operation.id });
		} catch (error) {
			results.push({
				id: site.id,
				name: site.name,
				status: 'skipped',
				detail: error instanceof ControlError ? error.message : 'internal error',
			});
		}
	}
	for (const id of new Set(input.websiteIds ?? [])) {
		if (!sites.some((site) => site.id === id))
			results.push({ id, name: id, status: 'skipped', detail: 'site unavailable' });
	}
	return results;
}
