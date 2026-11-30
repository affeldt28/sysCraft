import { z } from 'zod';

export const databaseEngineSchema = z.enum(['mariadb', 'postgres']);
export type DatabaseEngine = z.infer<typeof databaseEngineSchema>;
const protectedNames = new Set([
	'root',
	'mysql',
	'information_schema',
	'performance_schema',
	'sys',
	'postgres',
	'template0',
	'template1',
	'syscraft',
	'syscraft_hosting',
]);
export const databaseIdentifierSchema = (engine: DatabaseEngine) =>
	z
		.string()
		.max(engine === 'postgres' ? 63 : 64)
		.regex(/^[a-z][a-z0-9_]*$/)
		.refine(
			(name) =>
				!protectedNames.has(name) &&
				!name.startsWith('pg_') &&
				!name.startsWith('syscraft_control') &&
				!name.startsWith('syscraft_cluster_') &&
				!name.startsWith('syscraft_provision_') &&
				!name.startsWith('syscraft_monitor_'),
			'System and SysCraft control-plane names are protected',
		);
const instanceBase = z.object({
	idempotencyKey: z.uuid(),
	serverId: z.uuid(),
	name: z.string().trim().min(1).max(100),
	cpu_cores: z.number().min(0.1).max(32),
	memory_mib: z.number().int().min(256).max(65536),
	max_connections: z.number().int().min(10).max(1000),
});
export const databaseInstanceCreateSchema = z
	.discriminatedUnion('engine', [
		instanceBase.extend({ engine: z.literal('mariadb'), version: z.literal('11.8') }).strict(),
		instanceBase.extend({ engine: z.literal('postgres'), version: z.literal('18') }).strict(),
	])
	.refine(
		(v) => v.max_connections <= v.memory_mib / 4,
		'Connection limits must leave memory for database work',
	);
const mariaPrivileges = z.enum([
	'SELECT',
	'INSERT',
	'UPDATE',
	'DELETE',
	'CREATE',
	'ALTER',
	'INDEX',
	'DROP',
	'EXECUTE',
	'TRIGGER',
	'SHOW_VIEW',
	'CREATE_VIEW',
	'CREATE_ROUTINE',
	'ALTER_ROUTINE',
	'EVENT',
	'CREATE_TEMPORARY_TABLES',
	'LOCK_TABLES',
]);
const unique = <T extends z.ZodType>(type: T, max: number) =>
	z
		.array(type)
		.max(max)
		.refine((items) => new Set(items).size === items.length, 'Duplicate privileges');
export const databasePermissionsSchema = z.discriminatedUnion('engine', [
	z.object({ engine: z.literal('mariadb'), privileges: unique(mariaPrivileges, 17) }).strict(),
	z
		.object({
			engine: z.literal('postgres'),
			database_privileges: unique(z.enum(['CONNECT', 'CREATE', 'TEMPORARY']), 3),
			schema_privileges: unique(z.enum(['USAGE', 'CREATE']), 2),
			table_privileges: unique(
				z.enum([
					'SELECT',
					'INSERT',
					'UPDATE',
					'DELETE',
					'TRUNCATE',
					'REFERENCES',
					'TRIGGER',
				]),
				7,
			),
			sequence_privileges: unique(z.enum(['USAGE', 'SELECT', 'UPDATE']), 3),
			routine_execute: z.boolean(),
			future_objects: z.boolean(),
			database_owner: z.boolean(),
		})
		.strict(),
]);
export type DatabasePermissions = z.infer<typeof databasePermissionsSchema>;
export type DatabasePermissionPreset = 'read_only' | 'read_write' | 'application_owner';
export function databasePermissionPreset(
	engine: DatabaseEngine,
	preset: DatabasePermissionPreset,
): DatabasePermissions {
	const owner = preset === 'application_owner',
		write = preset !== 'read_only';
	return engine === 'mariadb'
		? {
				engine,
				privileges: owner
					? [...mariaPrivileges.options]
					: write
						? ['SELECT', 'SHOW_VIEW', 'INSERT', 'UPDATE', 'DELETE']
						: ['SELECT', 'SHOW_VIEW'],
			}
		: {
				engine,
				database_privileges: owner ? ['CONNECT', 'CREATE', 'TEMPORARY'] : ['CONNECT'],
				schema_privileges: owner ? ['USAGE', 'CREATE'] : ['USAGE'],
				table_privileges: owner
					? ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']
					: write
						? ['SELECT', 'INSERT', 'UPDATE', 'DELETE']
						: ['SELECT'],
				sequence_privileges: owner
					? ['USAGE', 'SELECT', 'UPDATE']
					: write
						? ['USAGE', 'SELECT']
						: ['SELECT'],
				routine_execute: owner,
				future_objects: true,
				database_owner: owner,
			};
}
function validAccountHost(value: string) {
	if (
		value === 'localhost' ||
		z.ipv4().safeParse(value).success ||
		z.ipv6().safeParse(value).success
	)
		return true;
	const [ip, mask, ...rest] = value.split('/');
	if (
		rest.length ||
		!ip ||
		!mask ||
		!z.ipv4().safeParse(ip).success ||
		!z.ipv4().safeParse(mask).success
	)
		return false;
	const number = (text: string) =>
		text.split('.').reduce((sum, part) => (sum * 256 + Number(part)) >>> 0, 0);
	const m = number(mask),
		inverse = ~m >>> 0;
	return m !== 0 && (inverse & ((inverse + 1) >>> 0)) === 0 && (number(ip) & inverse) === 0;
}
export const databaseUserCreateSchema = z.discriminatedUnion('engine', [
	z
		.object({
			engine: z.literal('mariadb'),
			instanceId: z.uuid(),
			idempotencyKey: z.uuid(),
			username: databaseIdentifierSchema('mariadb').max(80),
			account_host: z.string().max(255),
			acknowledge_wildcard: z.boolean().default(false),
		})
		.strict()
		.refine(
			(v) =>
				v.account_host === '%' ? v.acknowledge_wildcard : validAccountHost(v.account_host),
			'Use an exact address or network/netmask; wildcard access requires acknowledgement',
		),
	z
		.object({
			engine: z.literal('postgres'),
			instanceId: z.uuid(),
			idempotencyKey: z.uuid(),
			username: databaseIdentifierSchema('postgres'),
		})
		.strict(),
]);
export const databaseCreateSchema = z.discriminatedUnion('engine', [
	z
		.object({
			engine: z.literal('mariadb'),
			instanceId: z.uuid(),
			idempotencyKey: z.uuid(),
			name: databaseIdentifierSchema('mariadb'),
			character_set: z.literal('utf8mb4'),
			collation: z.literal('utf8mb4_unicode_ci'),
		})
		.strict(),
	z
		.object({
			engine: z.literal('postgres'),
			instanceId: z.uuid(),
			idempotencyKey: z.uuid(),
			name: databaseIdentifierSchema('postgres'),
			ownerId: z.uuid(),
			encoding: z.literal('UTF8'),
			locale: z.literal('C.UTF-8'),
		})
		.strict(),
]);
export const databaseHealthSchema = z
	.object({
		engine: databaseEngineSchema,
		authenticated: z.literal(true),
		version: z.string().min(1).max(80),
		sampled_at_unix_seconds: z.number().int().nonnegative(),
	})
	.strict();
export const databaseDesiredStateSchema = z.enum(['present', 'stopped', 'deleted']);
export const databaseObservedStateSchema = z.enum([
	'unknown',
	'provisioning',
	'ready',
	'stopped',
	'missing',
	'unavailable',
	'drifted',
	'failed',
	'deleted',
]);
export const databaseInstancePublicSchema = z
	.object({
		id: z.uuid(),
		serverId: z.uuid(),
		name: z.string(),
		engine: databaseEngineSchema,
		version: z.string(),
		purpose: z.enum(['hosting', 'control_plane']),
		desiredState: databaseDesiredStateSchema,
		observedState: databaseObservedStateSchema,
		createdAt: z.iso.datetime(),
		updatedAt: z.iso.datetime(),
	})
	.strict();
export const databasePublicSchema = z
	.object({
		id: z.uuid(),
		instanceId: z.uuid(),
		engine: databaseEngineSchema,
		name: z.string(),
		ownerId: z.uuid().nullable(),
		encoding: z.string(),
		collation: z.string().nullable(),
		desiredState: databaseDesiredStateSchema,
		observedState: databaseObservedStateSchema,
		createdAt: z.iso.datetime(),
		updatedAt: z.iso.datetime(),
	})
	.strict();
export const databaseUserPublicSchema = z
	.object({
		id: z.uuid(),
		instanceId: z.uuid(),
		engine: databaseEngineSchema,
		username: z.string(),
		accountHost: z.string().nullable(),
		status: z.enum(['pending', 'active', 'disabled', 'missing', 'failed', 'deleted']),
		createdAt: z.iso.datetime(),
		updatedAt: z.iso.datetime(),
	})
	.strict();

export const databaseErrorCodeSchema = z.enum([
	'database_validation_error',
	'database_protected',
	'database_authentication_failed',
	'database_permission_denied',
	'database_resource_conflict',
	'database_not_found',
	'database_tls_failed',
	'database_timeout',
	'database_engine_mismatch',
	'database_unavailable',
]);

export const databaseInstanceCommandSchema = z
	.object({
		instanceId: z.uuid(),
		idempotencyKey: z.uuid(),
		command: z.enum(['start', 'stop', 'restart', 'delete', 'inspect', 'resources']),
		acknowledgeDependencies: z.boolean().default(false),
		cpuCores: z.number().min(0.1).max(32).optional(),
		memoryMib: z.number().int().min(256).max(65536).optional(),
	})
	.strict();
export const databaseInstanceObservationSchema = z.object({
	state: z.enum(['ready', 'stopped', 'deleted', 'unavailable', 'drifted']),
	drift: z.array(z.string().max(100)).max(100).optional(),
	container_metrics: z
		.object({
			cpu_percent: z.number().nullable().optional(),
			memory_used_bytes: z.number().nullable().optional(),
			memory_limit_bytes: z.number().nullable().optional(),
		})
		.nullable()
		.optional(),
	container_id: z.string().optional(),
	hostname: z.string().optional(),
	port: z.number().int().optional(),
	tls: z.boolean().optional(),
	private: z.boolean().optional(),
	retained_storage: z.boolean().optional(),
	health: databaseHealthSchema.nullable().optional(),
	metrics: z
		.object({
			uptime_seconds: z.number().nullable(),
			active_connections: z.number(),
			maximum_connections: z.number(),
			database_bytes: z.number().nullable(),
			transactions: z.number().nullable(),
			slow_queries: z.number().nullable(),
		})
		.nullable()
		.optional(),
	steps: z.array(z.string().max(100)).max(32).optional(),
});

const logicalBase = z.object({ instanceId: z.uuid(), idempotencyKey: z.uuid() });
export const databaseProvisionSchema = z.discriminatedUnion('kind', [
	logicalBase
		.extend({ kind: z.literal('detach_website'), databaseId: z.uuid(), websiteId: z.uuid() })
		.strict(),
	logicalBase
		.extend({
			kind: z.literal('associate'),
			databaseId: z.uuid(),
			containerId: z.uuid(),
			detach: z.boolean(),
		})
		.strict(),
	logicalBase
		.extend({
			kind: z.literal('create_user'),
			username: z.string().min(1).max(64),
			host: z.string().max(255).nullable(),
			acknowledgeWildcard: z.boolean().default(false),
		})
		.strict(),
	logicalBase
		.extend({
			kind: z.literal('create_database'),
			name: z.string().min(1).max(64),
			ownerId: z.uuid().nullable(),
		})
		.strict(),
	logicalBase
		.extend({
			kind: z.literal('delete_database'),
			databaseId: z.uuid(),
			confirmName: z.string(),
			acknowledgeNoBackup: z.literal(true),
		})
		.strict(),
	logicalBase
		.extend({ kind: z.literal('delete_user'), userId: z.uuid(), confirmName: z.string() })
		.strict(),
	logicalBase
		.extend({
			kind: z.literal('rotate_password'),
			userId: z.uuid(),
			acknowledgeDependencies: z.literal(true),
		})
		.strict(),
	logicalBase
		.extend({
			kind: z.literal('permissions'),
			databaseId: z.uuid(),
			userId: z.uuid(),
			policy: databasePermissionsSchema,
		})
		.strict(),
]);

export const databaseCatalogSchema = z.object({
	databases: z.array(
		z.object({
			id: z.uuid(),
			name: z.string(),
			exists: z.boolean(),
			information: z
				.object({ name: z.string(), bytes: z.number(), connections: z.number() })
				.nullable(),
		}),
	),
	users: z.array(z.object({ id: z.uuid(), username: z.string(), exists: z.boolean() })),
	drift: z.array(z.string().max(200)),
	external_read_only: z.array(z.string()),
});
