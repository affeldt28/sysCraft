import { sql } from 'drizzle-orm';
import {
	type AnyPgColumn,
	boolean,
	check,
	doublePrecision,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { inspectDns } from '../domain-dns';
import type { inspectServedTls } from '../domain-tls';

const time = (name: string) => timestamp(name, { withTimezone: true });
export const user = pgTable('user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: boolean('email_verified').notNull().default(false),
	image: text('image'),
	role: text('role').notNull().default('admin'),
	disabled: boolean('disabled').notNull().default(false),
	createdAt: time('created_at').notNull().defaultNow(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});
export const roles = pgTable('roles', {
	id: text('id').primaryKey(),
	slug: text('slug').notNull().unique(),
	name: text('name').notNull(),
	description: text('description').notNull().default(''),
	isSystem: boolean('is_system').notNull().default(false),
	permissions: jsonb('permissions')
		.$type<import('@syscraft/api-contract').Permission[]>()
		.notNull()
		.default([]),
	createdAt: time('created_at').notNull().defaultNow(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});
export const session = pgTable('session', {
	id: text('id').primaryKey(),
	token: text('token').notNull().unique(),
	userId: text('user_id')
		.notNull()
		.references(() => user.id, { onDelete: 'cascade' }),
	expiresAt: time('expires_at').notNull(),
	ipAddress: text('ip_address'),
	userAgent: text('user_agent'),
	createdAt: time('created_at').notNull().defaultNow(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});
export const account = pgTable('account', {
	id: text('id').primaryKey(),
	accountId: text('account_id').notNull(),
	providerId: text('provider_id').notNull(),
	userId: text('user_id')
		.notNull()
		.references(() => user.id, { onDelete: 'cascade' }),
	accessToken: text('access_token'),
	refreshToken: text('refresh_token'),
	idToken: text('id_token'),
	accessTokenExpiresAt: time('access_token_expires_at'),
	refreshTokenExpiresAt: time('refresh_token_expires_at'),
	scope: text('scope'),
	password: text('password'),
	createdAt: time('created_at').notNull().defaultNow(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});
export const verification = pgTable('verification', {
	id: text('id').primaryKey(),
	identifier: text('identifier').notNull(),
	value: text('value').notNull(),
	expiresAt: time('expires_at').notNull(),
	createdAt: time('created_at').notNull().defaultNow(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});
export const rateLimit = pgTable('rate_limit', {
	id: text('id').primaryKey(),
	key: text('key').notNull().unique(),
	count: integer('count').notNull(),
	lastRequest: doublePrecision('last_request').notNull(),
});
export const servers = pgTable(
	'servers',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		hostname: text('hostname').notNull(),
		endpointRef: text('endpoint_ref').notNull(),
		transportMode: text('transport_mode').notNull().default('static'),
		agentIdentity: text('agent_identity'),
		protocolVersion: text('protocol_version'),
		status: text('status').notNull().default('Unavailable'),
		connectionState: text('connection_state').notNull().default('Unknown'),
		capabilities: jsonb('capabilities').$type<
			import('@syscraft/api-contract').AgentCapabilities | null
		>(),
		agentVersion: text('agent_version'),
		lastConnectedAt: time('last_connected_at'),
		lastHeartbeatAt: time('last_heartbeat_at'),
		dockerAvailable: boolean('docker_available'),
		cpuCores: integer('cpu_cores'),
		memoryTotalBytes: doublePrecision('memory_total_bytes'),
		memoryAvailableBytes: doublePrecision('memory_available_bytes'),
		diskTotalBytes: doublePrecision('disk_total_bytes'),
		diskAvailableBytes: doublePrecision('disk_available_bytes'),
		runningContainers: integer('running_containers'),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(table) => [
		uniqueIndex('servers_endpoint_unique').on(table.endpointRef),
		uniqueIndex('servers_agent_identity_unique')
			.on(table.agentIdentity)
			.where(sql`${table.agentIdentity} IS NOT NULL`),
		check('servers_transport_mode', sql`${table.transportMode} IN ('static','outbound')`),
		check(
			'servers_connection_state',
			sql`${table.connectionState} IN ('Online','Offline','Degraded','Stale','Unknown')`,
		),
	],
);
export const snapshots = pgTable(
	'server_snapshots',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id, { onDelete: 'cascade' }),
		timestamp: time('timestamp').notNull(),
		cpu: doublePrecision('cpu'),
		memory: doublePrecision('memory'),
		disk: doublePrecision('disk'),
		networkRx: doublePrecision('network_rx'),
		networkTx: doublePrecision('network_tx'),
	},
	(table) => [
		uniqueIndex('snapshots_server_time').on(table.serverId, table.timestamp),
		index('snapshots_timestamp').on(table.timestamp),
	],
);
export const auditEvents = pgTable(
	'audit_events',
	{
		id: text('id').primaryKey(),
		actor: text('actor').notNull(),
		action: text('action').notNull(),
		resourceType: text('resource_type').notNull(),
		resourceId: text('resource_id'),
		timestamp: time('timestamp').notNull().defaultNow(),
		result: text('result').notNull(),
		metadata: jsonb('metadata')
			.$type<Record<string, string | number | boolean>>()
			.notNull()
			.default({}),
	},
	(table) => [index('audit_timestamp').on(table.timestamp)],
);
export const settings = pgTable('application_settings', {
	key: text('key').primaryKey(),
	value: jsonb('value').$type<Record<string, unknown>>().notNull(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});

// Discovery and ownership are separate: external resources are never adopted.
export const dockerResources = pgTable(
	'docker_resources',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		serverIdentity: text('server_identity').notNull(),
		projectId: text('project_id').notNull(),
		kind: text('kind').notNull(),
		dockerId: text('docker_id'),
		name: text('name').notNull(),
		digest: text('digest'),
		deletedAt: time('deleted_at'),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(table) => [uniqueIndex('docker_resources_id_server_unique').on(table.id, table.serverId)],
);
export const operations = pgTable(
	'infrastructure_operations',
	{
		id: text('id').primaryKey(),
		type: text('type').notNull(),
		resourceType: text('resource_type').notNull(),
		resourceId: text('resource_id')
			.notNull()
			.references(() => dockerResources.id),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		requestedBy: text('requested_by')
			.notNull()
			.references(() => user.id),
		status: text('status').notNull().default('Pending'),
		progress: integer('progress').notNull().default(0),
		errorCode: text('error_code'),
		safeMessage: text('safe_message'),
		result: jsonb('result').$type<Record<string, unknown>>(),
		manualIntervention: boolean('manual_intervention').notNull().default(false),
		idempotencyKey: text('idempotency_key').notNull().unique(),
		fingerprint: text('fingerprint').notNull(),
		// Encrypted until completion; excluded from public DTOs.
		payload: text('payload'),
		attempts: integer('attempts').notNull().default(0),
		leaseOwner: text('lease_owner'),
		leaseUntil: time('lease_until'),
		createdAt: time('created_at').notNull().defaultNow(),
		startedAt: time('started_at'),
		completedAt: time('completed_at'),
	},
	(table) => [
		index('operations_queue').on(table.status, table.leaseUntil),
		index('operations_resource').on(table.resourceId),
	],
);

export const projects = pgTable(
	'projects',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		slug: text('slug').notNull().unique(),
		description: text('description').notNull().default(''),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		status: text('status').notNull().default('active'),
		defaultPhpVersion: text('default_php_version'),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
		deletedAt: time('deleted_at'),
	},
	(table) => [
		index('projects_server').on(table.serverId),
		check('projects_status', sql`${table.status} IN ('active','suspended')`),
		check(
			'projects_default_php_version',
			sql`${table.defaultPhpVersion} ~ '^[1-9][0-9]?[.](0|[1-9][0-9]?)$'`,
		),
	],
);

export const websites = pgTable(
	'websites',
	{
		id: text('id')
			.primaryKey()
			.references(() => dockerResources.id),
		name: text('name').notNull(),
		type: text('type').notNull().default('wordpress'),
		title: text('title').notNull(),
		description: text('description').notNull().default(''),
		primaryDomain: text('primary_domain').notNull(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
		sourceWebsiteId: text('source_website_id').references((): AnyPgColumn => websites.id, {
			onDelete: 'set null',
		}),
		environmentKind: text('environment_kind').notNull().default('production'),
		lastSyncedAt: time('last_synced_at'),
		stagingConfig: jsonb('staging_config').$type<Record<string, unknown>>(),
		runtime: jsonb('runtime')
			.$type<import('@syscraft/api-contract').WebsiteRuntime>()
			.notNull(),
		desiredState: text('desired_state').notNull().default('running'),
		observedState: text('observed_state').notNull().default('provisioning'),
		provisioningStatus: text('provisioning_status').notNull().default('Pending'),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
		lastDeploymentAt: time('last_deployment_at'),
		observation: jsonb('observation').$type<Record<string, unknown>>().notNull().default({}),
		encryptedSecrets: text('encrypted_secrets').notNull(),
		creationKey: text('creation_key').notNull().unique(),
		creationFingerprint: text('creation_fingerprint').notNull(),
		deletedAt: time('deleted_at'),
	},
	(table) => [
		uniqueIndex('websites_id_server_unique').on(table.id, table.serverId),
		index('websites_project').on(table.projectId),
		index('websites_source_website').on(table.sourceWebsiteId),
	],
);
export const userRoleAssignments = pgTable(
	'user_role_assignments',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		roleId: text('role_id')
			.notNull()
			.references(() => roles.id, { onDelete: 'restrict' }),
		scopeType: text('scope_type').notNull(),
		projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
		websiteId: text('website_id').references(() => websites.id, { onDelete: 'cascade' }),
		createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(table) => [
		check('ura_scope_type', sql`${table.scopeType} IN ('project','website')`),
		check(
			'ura_scope_target',
			sql`(${table.scopeType} = 'project' AND ${table.projectId} IS NOT NULL AND ${table.websiteId} IS NULL) OR (${table.scopeType} = 'website' AND ${table.websiteId} IS NOT NULL AND ${table.projectId} IS NULL)`,
		),
		uniqueIndex('ura_user_project_unique')
			.on(table.userId, table.projectId)
			.where(sql`${table.scopeType} = 'project'`),
		uniqueIndex('ura_user_website_unique')
			.on(table.userId, table.websiteId)
			.where(sql`${table.scopeType} = 'website'`),
		index('ura_project_idx').on(table.projectId),
		index('ura_website_idx').on(table.websiteId),
	],
);
export const websiteDomains = pgTable('website_domains', {
	hostname: text('hostname').primaryKey(),
	websiteId: text('website_id')
		.notNull()
		.references(() => websites.id),
	primary: boolean('primary').notNull().default(false),
	tlsRequested: boolean('tls_requested').notNull().default(false),
	observedRouting: jsonb('observed_routing').$type<{
		status: string;
		tls: 'configured' | 'degraded' | null;
	}>(),
	dnsInspection: jsonb('dns_inspection').$type<Awaited<ReturnType<typeof inspectDns>>>(),
	certificateInspection:
		jsonb('certificate_inspection').$type<Awaited<ReturnType<typeof inspectServedTls>>>(),
	certificateCheckClaimedAt: time('certificate_check_claimed_at'),
});
export const websiteComponents = pgTable('website_components', {
	id: text('id').primaryKey(),
	websiteId: text('website_id')
		.notNull()
		.references(() => websites.id),
	role: text('role').notNull(),
	kind: text('kind').notNull(),
	dockerId: text('docker_id').notNull(),
	resourceId: text('resource_id').notNull(),
	retained: boolean('retained').notNull().default(false),
});
export const hostingInfrastructure = pgTable('hosting_infrastructure', {
	serverId: text('server_id')
		.primaryKey()
		.references(() => servers.id),
	encryptedSecrets: text('encrypted_secrets').notNull(),
	createdAt: time('created_at').notNull().defaultNow(),
});

// Ciphertext is kept separately from ordinary database DTOs. Subjects and purpose are authenticated.
export const databaseCredentials = pgTable(
	'database_credentials',
	{
		id: text('id').primaryKey(),
		subjectId: text('subject_id').notNull(),
		purpose: text('purpose').notNull(),
		envelope: text('envelope').notNull(),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		check(
			'database_credential_purpose',
			sql`${t.purpose} IN ('instance_admin','instance_monitor','application_user')`,
		),
	],
);
export const databaseInstances = pgTable(
	'database_instances',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		name: text('name').notNull(),
		engine: text('engine').$type<import('@syscraft/api-contract').DatabaseEngine>().notNull(),
		version: text('version').notNull(),
		purpose: text('purpose').$type<'hosting' | 'control_plane'>().notNull().default('hosting'),
		desiredState: text('desired_state').notNull().default('present'),
		observedState: text('observed_state').notNull().default('unknown'),
		volumeResourceId: text('volume_resource_id'),
		networkResourceId: text('network_resource_id'),
		cpuCores: doublePrecision('cpu_cores').notNull(),
		memoryMib: integer('memory_mib').notNull(),
		maxConnections: integer('max_connections').notNull(),
		adminCredentialId: text('admin_credential_id')
			.notNull()
			.references(() => databaseCredentials.id),
		monitorCredentialId: text('monitor_credential_id')
			.notNull()
			.references(() => databaseCredentials.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
		deletedAt: time('deleted_at'),
	},
	(t) => [
		uniqueIndex('database_instances_id_engine_unique').on(t.id, t.engine),
		uniqueIndex('database_instances_id_server_engine_unique').on(t.id, t.serverId, t.engine),
		uniqueIndex('database_instances_name_unique')
			.on(t.serverId, t.name)
			.where(sql`${t.deletedAt} IS NULL`),
		foreignKey({
			columns: [t.id, t.serverId],
			foreignColumns: [dockerResources.id, dockerResources.serverId],
		}),
		foreignKey({
			columns: [t.volumeResourceId, t.serverId],
			foreignColumns: [dockerResources.id, dockerResources.serverId],
		}),
		foreignKey({
			columns: [t.networkResourceId, t.serverId],
			foreignColumns: [dockerResources.id, dockerResources.serverId],
		}),
		check(
			'database_instance_engine_version',
			sql`(${t.engine}='mariadb' AND ${t.version}='11.8') OR (${t.engine}='postgres' AND ${t.version}='18')`,
		),
		check('database_instance_purpose', sql`${t.purpose} IN ('hosting','control_plane')`),
		check(
			'database_instance_limits',
			sql`${t.cpuCores} BETWEEN 0.1 AND 32 AND ${t.memoryMib} BETWEEN 256 AND 65536 AND ${t.maxConnections} BETWEEN 10 AND 1000 AND ${t.maxConnections} <= ${t.memoryMib}/4`,
		),
		check(
			'database_instance_separate_credentials',
			sql`${t.adminCredentialId} <> ${t.monitorCredentialId}`,
		),
		check(
			'database_instance_desired_state',
			sql`${t.desiredState} IN ('present','stopped','deleted')`,
		),
	],
);
export const managedDatabases = pgTable(
	'managed_databases',
	{
		id: text('id').primaryKey(),
		instanceId: text('instance_id').notNull(),
		engine: text('engine').$type<import('@syscraft/api-contract').DatabaseEngine>().notNull(),
		name: text('name').notNull(),
		ownerId: text('owner_id'),
		encoding: text('encoding').notNull(),
		collation: text('collation'),
		desiredState: text('desired_state').notNull().default('present'),
		observedState: text('observed_state').notNull().default('unknown'),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
		deletedAt: time('deleted_at'),
	},
	(t) => [
		check(
			'managed_database_owner',
			sql`(${t.engine}='postgres' AND ${t.ownerId} IS NOT NULL) OR (${t.engine}='mariadb' AND ${t.ownerId} IS NULL)`,
		),
		foreignKey({
			columns: [t.ownerId, t.instanceId, t.engine],
			foreignColumns: [databaseUsers.id, databaseUsers.instanceId, databaseUsers.engine],
		}),
		uniqueIndex('managed_databases_name_unique')
			.on(t.instanceId, t.name)
			.where(sql`${t.deletedAt} IS NULL`),
		uniqueIndex('managed_databases_id_instance_engine_unique').on(t.id, t.instanceId, t.engine),
		foreignKey({
			columns: [t.instanceId, t.engine],
			foreignColumns: [databaseInstances.id, databaseInstances.engine],
		}),
		check(
			'managed_database_encoding',
			sql`(${t.engine}='mariadb' AND ${t.encoding}='utf8mb4' AND ${t.collation} IS NOT NULL AND ${t.collation}='utf8mb4_unicode_ci') OR (${t.engine}='postgres' AND ${t.encoding}='UTF8' AND ${t.collation} IS NULL)`,
		),
		check('managed_database_desired_state', sql`${t.desiredState} IN ('present','deleted')`),
	],
);
export const databaseUsers = pgTable(
	'database_users',
	{
		id: text('id').primaryKey(),
		instanceId: text('instance_id').notNull(),
		engine: text('engine').$type<import('@syscraft/api-contract').DatabaseEngine>().notNull(),
		username: text('username').notNull(),
		accountHost: text('account_host'),
		acknowledgeWildcard: boolean('acknowledge_wildcard').notNull().default(false),
		credentialId: text('credential_id')
			.notNull()
			.references(() => databaseCredentials.id),
		status: text('status').notNull().default('pending'),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
		deletedAt: time('deleted_at'),
	},
	(t) => [
		uniqueIndex('database_users_identity_unique')
			.on(t.instanceId, t.username, sql`coalesce(${t.accountHost},'')`)
			.where(sql`${t.deletedAt} IS NULL`),
		uniqueIndex('database_users_id_instance_engine_unique').on(t.id, t.instanceId, t.engine),
		foreignKey({
			columns: [t.instanceId, t.engine],
			foreignColumns: [databaseInstances.id, databaseInstances.engine],
		}),
		check(
			'database_user_host_scope',
			sql`(${t.engine}='mariadb' AND ${t.accountHost} IS NOT NULL AND (${t.accountHost} <> '%' OR ${t.acknowledgeWildcard})) OR (${t.engine}='postgres' AND ${t.accountHost} IS NULL AND NOT ${t.acknowledgeWildcard})`,
		),
		check(
			'database_user_status',
			sql`${t.status} IN ('pending','active','disabled','missing','failed','deleted')`,
		),
	],
);
export const databaseGrants = pgTable(
	'database_grants',
	{
		databaseId: text('database_id').notNull(),
		userId: text('user_id').notNull(),
		instanceId: text('instance_id').notNull(),
		engine: text('engine').$type<import('@syscraft/api-contract').DatabaseEngine>().notNull(),
		policy: jsonb('policy')
			.$type<import('@syscraft/api-contract').DatabasePermissions>()
			.notNull(),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.databaseId, t.userId] }),
		foreignKey({
			columns: [t.databaseId, t.instanceId, t.engine],
			foreignColumns: [
				managedDatabases.id,
				managedDatabases.instanceId,
				managedDatabases.engine,
			],
		}),
		foreignKey({
			columns: [t.userId, t.instanceId, t.engine],
			foreignColumns: [databaseUsers.id, databaseUsers.instanceId, databaseUsers.engine],
		}),
		check('database_grant_engine', sql`coalesce(${t.policy}->>'engine' = ${t.engine},false)`),
	],
);
export const databaseAssociations = pgTable(
	'database_associations',
	{
		id: text('id').primaryKey(),
		databaseId: text('database_id').notNull(),
		instanceId: text('instance_id').notNull(),
		serverId: text('server_id').notNull(),
		engine: text('engine').$type<import('@syscraft/api-contract').DatabaseEngine>().notNull(),
		websiteId: text('website_id'),
		containerResourceId: text('container_resource_id'),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [
		foreignKey({
			columns: [t.databaseId, t.instanceId, t.engine],
			foreignColumns: [
				managedDatabases.id,
				managedDatabases.instanceId,
				managedDatabases.engine,
			],
		}),
		foreignKey({
			columns: [t.instanceId, t.serverId, t.engine],
			foreignColumns: [
				databaseInstances.id,
				databaseInstances.serverId,
				databaseInstances.engine,
			],
		}),
		foreignKey({
			columns: [t.websiteId, t.serverId],
			foreignColumns: [websites.id, websites.serverId],
		}),
		foreignKey({
			columns: [t.containerResourceId, t.serverId],
			foreignColumns: [dockerResources.id, dockerResources.serverId],
		}),
		uniqueIndex('database_associations_website_unique').on(t.websiteId),
		uniqueIndex('database_associations_container_unique').on(
			t.databaseId,
			t.containerResourceId,
		),
		check(
			'database_association_target',
			sql`(${t.websiteId} IS NOT NULL AND ${t.containerResourceId} IS NULL AND ${t.engine}='mariadb') OR (${t.websiteId} IS NULL AND ${t.containerResourceId} IS NOT NULL)`,
		),
	],
);

// Backup credentials use the existing authenticated encryption envelope, never public DTOs.
export const backupSecrets = pgTable(
	'backup_secrets',
	{
		id: text('id').primaryKey(),
		subjectId: text('subject_id').notNull(),
		purpose: text('purpose').notNull(),
		envelope: text('envelope').notNull(),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [check('backup_secret_purpose', sql`${t.purpose} IN ('repository','storage')`)],
);
export const backupDestinations = pgTable(
	'backup_destinations',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		name: text('name').notNull(),
		configuration: jsonb('configuration')
			.$type<import('@syscraft/api-contract').BackupDestination>()
			.notNull(),
		credentialId: text('credential_id').references(() => backupSecrets.id),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [unique('backup_destination_id_server').on(t.id, t.serverId)],
);
export const backupRepositories = pgTable(
	'backup_repositories',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		destinationId: text('destination_id').notNull(),
		name: text('name').notNull(),
		credentialId: text('credential_id')
			.notNull()
			.references(() => backupSecrets.id),
		repositoryIdentifier: text('repository_identifier'),
		health: text('health').notNull().default('uninitialized'),
		lastCheckedAt: time('last_checked_at'),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		unique('backup_repository_id_server').on(t.id, t.serverId),
		foreignKey({
			columns: [t.id, t.serverId],
			foreignColumns: [dockerResources.id, dockerResources.serverId],
		}),
		foreignKey({
			columns: [t.destinationId, t.serverId],
			foreignColumns: [backupDestinations.id, backupDestinations.serverId],
		}),
		check(
			'backup_repository_health',
			sql`${t.health} IN ('uninitialized','ready','checked','unavailable','failed')`,
		),
	],
);
export const backupPolicies = pgTable(
	'backup_policies',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		repositoryId: text('repository_id').notNull(),
		name: text('name').notNull(),
		resourceType: text('resource_type').notNull(),
		resourceId: text('resource_id').notNull(),
		databaseId: text('database_id').references(() => managedDatabases.id),
		websiteId: text('website_id').references(() => websites.id),
		volumeResourceId: text('volume_resource_id').references(() => dockerResources.id),
		cron: text('cron').notNull(),
		timezone: text('timezone').notNull(),
		consistency: text('consistency').notNull(),
		retention: jsonb('retention')
			.$type<
				import('zod').infer<typeof import('@syscraft/api-contract').backupRetentionSchema>
			>()
			.notNull(),
		limits: jsonb('limits')
			.$type<
				import('zod').infer<typeof import('@syscraft/api-contract').backupLimitsSchema>
			>()
			.notNull(),
		enabled: boolean('enabled').notNull().default(false),
		lastRunAt: time('last_run_at'),
		nextRunAt: time('next_run_at').notNull(),
		consecutiveFailures: integer('consecutive_failures').notNull().default(0),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		unique('backup_policy_identity').on(t.id, t.repositoryId, t.resourceId),
		foreignKey({
			columns: [t.repositoryId, t.serverId],
			foreignColumns: [backupRepositories.id, backupRepositories.serverId],
		}),
		check(
			'backup_policy_source',
			sql`(${t.resourceType}='database' AND ${t.databaseId} IS NOT NULL AND ${t.resourceId}=${t.databaseId} AND ${t.websiteId} IS NULL AND ${t.volumeResourceId} IS NULL) OR (${t.resourceType}='website' AND ${t.websiteId} IS NOT NULL AND ${t.resourceId}=${t.websiteId} AND ${t.databaseId} IS NULL AND ${t.volumeResourceId} IS NULL) OR (${t.resourceType}='volume' AND ${t.volumeResourceId} IS NOT NULL AND ${t.resourceId}=${t.volumeResourceId} AND ${t.databaseId} IS NULL AND ${t.websiteId} IS NULL) OR (${t.resourceType}='configuration' AND ${t.resourceId}=${t.serverId} AND ${t.databaseId} IS NULL AND ${t.websiteId} IS NULL AND ${t.volumeResourceId} IS NULL)`,
		),
		foreignKey({
			columns: [t.websiteId, t.serverId],
			foreignColumns: [websites.id, websites.serverId],
		}),
		foreignKey({
			columns: [t.volumeResourceId, t.serverId],
			foreignColumns: [dockerResources.id, dockerResources.serverId],
		}),
		index('backup_policy_due').on(t.enabled, t.nextRunAt),
		check(
			'backup_policy_type',
			sql`${t.resourceType} IN ('website','database','volume','configuration')`,
		),
		check('backup_policy_consistency', sql`${t.consistency} IN ('offline','best_effort')`),
	],
);
export const backupRuns = pgTable(
	'backup_runs',
	{
		id: text('id').primaryKey(),
		policyId: text('policy_id')
			.notNull()
			.references(() => backupPolicies.id),
		repositoryId: text('repository_id')
			.notNull()
			.references(() => backupRepositories.id),
		resourceId: text('resource_id').notNull(),
		operationId: text('operation_id')
			.unique()
			.references(() => operations.id),
		window: time('window').notNull(),
		status: text('status').notNull().default('Pending'),
		errorCode: text('error_code'),
		startedAt: time('started_at'),
		completedAt: time('completed_at'),
		snapshotId: text('snapshot_id'),
		bytes: doublePrecision('bytes'),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex('backup_run_window').on(t.policyId, t.window),
		foreignKey({
			columns: [t.policyId, t.repositoryId, t.resourceId],
			foreignColumns: [
				backupPolicies.id,
				backupPolicies.repositoryId,
				backupPolicies.resourceId,
			],
		}),
		index('backup_runs_resource').on(t.resourceId, t.createdAt),
	],
);
export const backupSnapshots = pgTable(
	'backup_snapshots',
	{
		id: text('id').primaryKey(),
		repositoryId: text('repository_id')
			.notNull()
			.references(() => backupRepositories.id),
		policyId: text('policy_id')
			.notNull()
			.references(() => backupPolicies.id),
		resourceId: text('resource_id').notNull(),
		resourceType: text('resource_type').notNull(),
		runId: text('run_id')
			.notNull()
			.unique()
			.references(() => backupRuns.id),
		resticId: text('restic_id').notNull(),
		format: integer('format').notNull().default(1),
		metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
		verification: text('verification').notNull().default('not_verified'),
		verifiedAt: time('verified_at'),
		createdAt: time('created_at').notNull().defaultNow(),
		forgottenAt: time('forgotten_at'),
	},
	(t) => [
		uniqueIndex('backup_snapshot_repository_restic').on(t.repositoryId, t.resticId),
		check(
			'backup_snapshot_verification',
			sql`${t.verification} IN ('not_verified','metadata_verified','repository_checked','restore_tested','verification_failed')`,
		),
		foreignKey({
			columns: [t.policyId, t.repositoryId, t.resourceId],
			foreignColumns: [
				backupPolicies.id,
				backupPolicies.repositoryId,
				backupPolicies.resourceId,
			],
		}),
	],
);
export const backupRestores = pgTable(
	'backup_restores',
	{
		id: text('id').primaryKey(),
		snapshotId: text('snapshot_id')
			.notNull()
			.references(() => backupSnapshots.id),
		operationId: text('operation_id')
			.notNull()
			.unique()
			.references(() => operations.id),
		targetResourceId: text('target_resource_id'),
		mode: text('mode').notNull(),
		status: text('status').notNull().default('Pending'),
		verification: jsonb('verification').$type<Record<string, unknown>>(),
		startedAt: time('started_at'),
		completedAt: time('completed_at'),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [check('backup_restore_mode', sql`${t.mode} IN ('test','new','overwrite','files')`)],
);
export const backupRetentionReviews = pgTable('backup_retention_reviews', {
	id: text('id').primaryKey(),
	repositoryId: text('repository_id')
		.notNull()
		.references(() => backupRepositories.id),
	policyId: text('policy_id')
		.notNull()
		.references(() => backupPolicies.id),
	operationId: text('operation_id')
		.notNull()
		.unique()
		.references(() => operations.id),
	snapshotIds: jsonb('snapshot_ids').$type<string[]>().notNull(),
	createdBy: text('created_by')
		.notNull()
		.references(() => user.id),
	expiresAt: time('expires_at').notNull(),
	appliedAt: time('applied_at'),
	createdAt: time('created_at').notNull().defaultNow(),
});

// CrowdSec remains authoritative for alerts and decisions; these are SysCraft resources only.
export const securityInstallations = pgTable(
	'security_installations',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.unique()
			.references(() => servers.id),
		ownership: text('ownership').notNull().default('external_read_only'),
		containerId: text('container_id'),
		engineVersion: text('engine_version'),
		desired: boolean('desired').notNull().default(false),
		observed: jsonb('observed').$type<import('@syscraft/api-contract').SecurityObservation>(),
		lastObservedAt: time('last_observed_at'),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		unique('security_installation_server').on(t.id, t.serverId),
		check(
			'security_installation_ownership',
			sql`${t.ownership} IN ('managed','external_read_only')`,
		),
		check(
			'security_external_read_only',
			sql`${t.ownership} = 'managed' OR ${t.desired} = false`,
		),
	],
);
export const securityPolicies = pgTable(
	'security_policies',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		name: text('name').notNull(),
		configuration: jsonb('configuration')
			.$type<import('@syscraft/api-contract').SecurityPolicy>()
			.notNull(),
		revision: integer('revision').notNull().default(1),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		unique('security_policy_server').on(t.id, t.serverId),
		unique('security_policy_name').on(t.serverId, t.name),
		check('security_policy_revision', sql`${t.revision} > 0`),
	],
);
export const securityCredentials = pgTable(
	'security_credentials',
	{
		id: text('id').primaryKey(),
		installationId: text('installation_id')
			.notNull()
			.references(() => securityInstallations.id),
		purpose: text('purpose').notNull(),
		envelope: text('envelope').notNull(),
		createdAt: time('created_at').notNull().defaultNow(),
		rotatedAt: time('rotated_at'),
	},
	(t) => [
		unique('security_credential_purpose').on(t.installationId, t.purpose),
		check(
			'security_credential_capability',
			sql`${t.purpose} IN ('decision_reader','watcher','traefik_bouncer')`,
		),
	],
);

export const securityEvents = pgTable(
	'security_events',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id),
		nativeId: text('native_id').notNull(),
		kind: text('kind').notNull(),
		scenario: text('scenario').notNull(),
		source: text('source').notNull(),
		decisionCount: integer('decision_count').notNull(),
		occurredAt: time('occurred_at').notNull(),
		capturedAt: time('captured_at').notNull().defaultNow(),
	},
	(t) => [
		index('security_events_server_time').on(t.serverId, t.occurredAt),
		check(
			'security_event_kind',
			sql`${t.kind} IN ('detection','appsec_detection','manual_decision')`,
		),
		check('security_event_decision_count', sql`${t.decisionCount} BETWEEN 0 AND 1000`),
	],
);

// Phase 10: Fleet groups, labels, secure agent enrollment, credentials, placement, and fleet operations.
export const serverGroups = pgTable('server_groups', {
	id: text('id').primaryKey(),
	name: text('name').notNull().unique(),
	description: text('description').notNull().default(''),
	createdBy: text('created_by').references(() => user.id),
	createdAt: time('created_at').notNull().defaultNow(),
	updatedAt: time('updated_at').notNull().defaultNow(),
});

export const serverGroupMembers = pgTable(
	'server_group_members',
	{
		groupId: text('group_id')
			.notNull()
			.references(() => serverGroups.id, { onDelete: 'restrict' }),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id, { onDelete: 'cascade' }),
		assignedAt: time('assigned_at').notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.groupId, t.serverId] })],
);

export const serverLabels = pgTable(
	'server_labels',
	{
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		value: text('value').notNull(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.serverId, t.key] }),
		index('server_labels_key_value').on(t.key, t.value),
	],
);

export const agentEnrollments = pgTable(
	'agent_enrollments',
	{
		id: text('id').primaryKey(),
		tokenHash: text('token_hash').notNull().unique(),
		serverName: text('server_name').notNull(),
		expectedHostname: text('expected_hostname'),
		groupId: text('group_id').references(() => serverGroups.id, { onDelete: 'set null' }),
		labels: jsonb('labels').$type<Record<string, string>>().notNull().default({}),
		scopes: jsonb('scopes').$type<string[]>().notNull().default(['enroll']),
		reEnrollServerId: text('re_enroll_server_id').references(() => servers.id, {
			onDelete: 'cascade',
		}),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id),
		expiresAt: time('expires_at').notNull(),
		usedAt: time('used_at'),
		revokedAt: time('revoked_at'),
		serverId: text('server_id').references(() => servers.id, { onDelete: 'set null' }),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [index('agent_enrollments_expires').on(t.expiresAt)],
);

export const agentCredentials = pgTable(
	'agent_credentials',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.unique()
			.references(() => servers.id, { onDelete: 'cascade' }),
		agentIdentity: text('agent_identity').notNull().unique(),
		tokenFingerprint: text('token_fingerprint').notNull(),
		envelope: text('envelope').notNull(),
		previousEnvelope: text('previous_envelope'),
		previousExpiresAt: time('previous_expires_at'),
		status: text('status').notNull().default('active'),
		issuedAt: time('issued_at').notNull().defaultNow(),
		expiresAt: time('expires_at').notNull(),
		rotatedAt: time('rotated_at'),
		revokedAt: time('revoked_at'),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		check(
			'agent_credential_status',
			sql`${t.status} IN ('active','rotating','revoked','expired')`,
		),
		index('agent_credentials_expires').on(t.expiresAt),
	],
);

export const placementReservations = pgTable(
	'placement_reservations',
	{
		id: text('id').primaryKey(),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id, { onDelete: 'cascade' }),
		workloadType: text('workload_type').notNull(),
		workloadName: text('workload_name').notNull(),
		cpuCores: doublePrecision('cpu_cores').notNull(),
		memoryMib: integer('memory_mib').notNull(),
		storageMib: integer('storage_mib').notNull().default(0),
		status: text('status').notNull().default('reserved'),
		operationId: text('operation_id').references(() => operations.id, { onDelete: 'set null' }),
		requestedBy: text('requested_by')
			.notNull()
			.references(() => user.id),
		expiresAt: time('expires_at').notNull(),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		index('placement_reservations_server_active').on(t.serverId, t.status, t.expiresAt),
		check(
			'placement_reservation_workload',
			sql`${t.workloadType} IN ('wordpress','database','container')`,
		),
		check(
			'placement_reservation_status',
			sql`${t.status} IN ('reserved','committed','released','expired')`,
		),
	],
);

export const fleetOperations = pgTable(
	'fleet_operations',
	{
		id: text('id').primaryKey(),
		type: text('type').notNull(),
		status: text('status').notNull().default('Pending'),
		concurrencyLimit: integer('concurrency_limit').notNull().default(2),
		rolloutStrategy: text('rollout_strategy').notNull().default('staggered'),
		parameters: jsonb('parameters').$type<Record<string, unknown>>().notNull().default({}),
		requestedBy: text('requested_by')
			.notNull()
			.references(() => user.id),
		idempotencyKey: text('idempotency_key').notNull().unique(),
		createdAt: time('created_at').notNull().defaultNow(),
		startedAt: time('started_at'),
		completedAt: time('completed_at'),
	},
	(t) => [
		check(
			'fleet_operation_type',
			sql`${t.type} IN ('reconcile_status','rotate_credentials','agent_update','security_sync','proxy_check')`,
		),
		check(
			'fleet_operation_status',
			sql`${t.status} IN ('Pending','Running','Succeeded','PartiallyFailed','Failed','Cancelled')`,
		),
		check(
			'fleet_operation_strategy',
			sql`${t.rolloutStrategy} IN ('staggered','canary','parallel')`,
		),
	],
);

export const fleetOperationTargets = pgTable(
	'fleet_operation_targets',
	{
		id: text('id').primaryKey(),
		fleetOperationId: text('fleet_operation_id')
			.notNull()
			.references(() => fleetOperations.id, { onDelete: 'cascade' }),
		serverId: text('server_id')
			.notNull()
			.references(() => servers.id, { onDelete: 'cascade' }),
		operationId: text('operation_id').references(() => operations.id, { onDelete: 'set null' }),
		orderIndex: integer('order_index').notNull().default(0),
		status: text('status').notNull().default('Pending'),
		errorCode: text('error_code'),
		safeMessage: text('safe_message'),
		result: jsonb('result').$type<Record<string, unknown>>(),
		startedAt: time('started_at'),
		completedAt: time('completed_at'),
	},
	(t) => [
		unique('fleet_operation_target_unique').on(t.fleetOperationId, t.serverId),
		check(
			'fleet_operation_target_status',
			sql`${t.status} IN ('Pending','Running','Succeeded','Failed','Cancelled','Skipped')`,
		),
	],
);

export const gitCredentials = pgTable(
	'git_credentials',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		authType: text('auth_type').notNull(),
		username: text('username'),
		fingerprint: text('fingerprint').notNull(),
		envelope: text('envelope').notNull(),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
		deletedAt: time('deleted_at'),
	},
	(t) => [check('git_credential_auth_type', sql`${t.authType} IN ('https_token','ssh_key')`)],
);

export const websiteDeployments = pgTable(
	'website_deployments',
	{
		id: text('id').primaryKey(),
		websiteId: text('website_id')
			.notNull()
			.references(() => websites.id, { onDelete: 'cascade' }),
		operationId: text('operation_id').references(() => operations.id, { onDelete: 'set null' }),
		repositoryUrl: text('repository_url').notNull(),
		branch: text('branch').notNull(),
		tag: text('tag'),
		commitSha: text('commit_sha'),
		imageTag: text('image_tag'),
		imageDigest: text('image_digest'),
		buildStrategy: text('build_strategy').notNull(),
		buildStatus: text('build_status').notNull().default('Pending'),
		deploymentStatus: text('deployment_status').notNull().default('Pending'),
		actor: text('actor')
			.notNull()
			.references(() => user.id),
		logExcerpt: text('log_excerpt'),
		configSnapshot: jsonb('config_snapshot').$type<Record<string, unknown>>().notNull(),
		rollbackOfDeploymentId: text('rollback_of_deployment_id'),
		isActive: boolean('is_active').notNull().default(false),
		startedAt: time('started_at'),
		completedAt: time('completed_at'),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [
		index('website_deployments_website_created').on(t.websiteId, t.createdAt),
		index('website_deployments_active').on(t.websiteId, t.isActive),
		check('website_deployment_strategy', sql`${t.buildStrategy} IN ('static','dockerfile')`),
	],
);

export const maintenancePolicies = pgTable(
	'maintenance_policies',
	{
		id: text('id').primaryKey(),
		websiteId: text('website_id')
			.notNull()
			.unique()
			.references(() => websites.id, { onDelete: 'cascade' }),
		enabled: boolean('enabled').notNull().default(false),
		scheduleCron: text('schedule_cron').notNull(),
		timezone: text('timezone').notNull().default('UTC'),
		coreMode: text('core_mode').notNull().default('notify'),
		containerAutoUpdate: boolean('container_auto_update').notNull().default(false),
		pluginMode: text('plugin_mode').notNull().default('notify'),
		themeMode: text('theme_mode').notNull().default('notify'),
		requireBackup: boolean('require_backup').notNull().default(true),
		backupMaxAgeHours: integer('backup_max_age_hours').notNull().default(24),
		lastRunAt: time('last_run_at'),
		nextRunAt: time('next_run_at'),
		updatedBy: text('updated_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		check('maintenance_core_mode', sql`${t.coreMode} IN ('manual','notify','auto')`),
		check('maintenance_plugin_mode', sql`${t.pluginMode} IN ('manual','notify','auto')`),
		check('maintenance_theme_mode', sql`${t.themeMode} IN ('manual','notify','auto')`),
	],
);

export const maintenanceRuns = pgTable(
	'maintenance_runs',
	{
		id: text('id').primaryKey(),
		websiteId: text('website_id')
			.notNull()
			.references(() => websites.id, { onDelete: 'cascade' }),
		policyId: text('policy_id').references(() => maintenancePolicies.id, {
			onDelete: 'set null',
		}),
		trigger: text('trigger').notNull(),
		status: text('status').notNull().default('Pending'),
		scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
		operationIds: jsonb('operation_ids').$type<string[]>().notNull().default([]),
		summary: text('summary'),
		errorMessage: text('error_message'),
		startedAt: time('started_at').notNull().defaultNow(),
		completedAt: time('completed_at'),
		createdAt: time('created_at').notNull().defaultNow(),
	},
	(t) => [
		index('maintenance_runs_website_created').on(t.websiteId, t.createdAt),
		check('maintenance_run_trigger', sql`${t.trigger} IN ('scheduled','manual')`),
		check(
			'maintenance_run_status',
			sql`${t.status} IN ('Pending','Running','Succeeded','Failed','Skipped')`,
		),
	],
);

export const notifications = pgTable(
	'system_notifications',
	{
		id: text('id').primaryKey(),
		category: text('category').notNull(),
		severity: text('severity').notNull().default('info'),
		resourceType: text('resource_type'),
		resourceId: text('resource_id'),
		title: text('title').notNull(),
		message: text('message').notNull(),
		read: boolean('read').notNull().default(false),
		createdAt: time('created_at').notNull().defaultNow(),
		readAt: time('read_at'),
	},
	(t) => [
		index('system_notifications_read_created').on(t.read, t.createdAt),
		check(
			'system_notification_category',
			sql`${t.category} IN ('maintenance','deployment','security','system')`,
		),
		check('system_notification_severity', sql`${t.severity} IN ('info','warning','critical')`),
	],
);

export const websiteEnvironments = pgTable(
	'website_environments',
	{
		id: text('id').primaryKey(),
		websiteId: text('website_id')
			.notNull()
			.references(() => websites.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		label: text('label').notNull(),
		domains: jsonb('domains').$type<string[]>().notNull().default([]),
		cpuCores: doublePrecision('cpu_cores'),
		memoryMib: integer('memory_mib'),
		accessMode: text('access_mode').notNull().default('public'),
		allowedCidrs: jsonb('allowed_cidrs').$type<string[]>().notNull().default([]),
		autoDeployBranch: text('auto_deploy_branch'),
		pendingRestart: boolean('pending_restart').notNull().default(false),
		lastAppliedAt: time('last_applied_at'),
		updatedBy: text('updated_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [
		unique('website_environments_site_name').on(t.websiteId, t.name),
		check('website_environment_name', sql`${t.name} IN ('production','staging','development')`),
		check(
			'website_environment_access_mode',
			sql`${t.accessMode} IN ('public','basic_auth','ip_allowlist','basic_auth_and_ip')`,
		),
	],
);

export const websiteEnvironmentVariables = pgTable(
	'website_environment_variables',
	{
		id: text('id').primaryKey(),
		environmentId: text('environment_id')
			.notNull()
			.references(() => websiteEnvironments.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		isSecret: boolean('is_secret').notNull().default(false),
		plainValue: text('plain_value'),
		encryptedEnvelope: text('encrypted_envelope'),
		fingerprint: text('fingerprint'),
		updatedBy: text('updated_by')
			.notNull()
			.references(() => user.id),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(t) => [unique('website_env_vars_env_key').on(t.environmentId, t.key)],
);
