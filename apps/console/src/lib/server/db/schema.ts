import {
	boolean,
	doublePrecision,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
} from 'drizzle-orm/pg-core';

const time = (name: string) => timestamp(name, { withTimezone: true });
export const user = pgTable('user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: boolean('email_verified').notNull().default(false),
	image: text('image'),
	role: text('role').notNull().default('admin'),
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
		status: text('status').notNull().default('Unavailable'),
		agentVersion: text('agent_version'),
		lastConnectedAt: time('last_connected_at'),
		createdAt: time('created_at').notNull().defaultNow(),
		updatedAt: time('updated_at').notNull().defaultNow(),
	},
	(table) => [uniqueIndex('servers_endpoint_unique').on(table.endpointRef)],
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
export const dockerResources = pgTable('docker_resources', {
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
});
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

export const websites = pgTable('websites', {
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
	runtime: jsonb('runtime').$type<import('@ferrix/api-contract').WebsiteRuntime>().notNull(),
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
});
export const websiteDomains = pgTable('website_domains', {
	hostname: text('hostname').primaryKey(),
	websiteId: text('website_id')
		.notNull()
		.references(() => websites.id),
	primary: boolean('primary').notNull().default(false),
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
