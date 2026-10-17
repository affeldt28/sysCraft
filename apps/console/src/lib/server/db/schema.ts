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
