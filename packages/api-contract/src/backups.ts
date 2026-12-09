import { z } from 'zod';
import { websiteRuntimeSchema } from './websites';

export const backupResourceTypeSchema = z.enum(['website', 'database', 'volume', 'configuration']);
export const backupVerificationSchema = z.enum([
	'not_verified',
	'metadata_verified',
	'repository_checked',
	'restore_tested',
	'verification_failed',
]);
const name = z.string().trim().min(1).max(100);
export const backupDestinationSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('local') }).strict(),
	z
		.object({
			type: z.literal('s3'),
			endpoint: z
				.url()
				.max(500)
				.refine((text) => {
					const u = new URL(text);
					return (
						u.protocol === 'https:' &&
						!u.username &&
						!u.password &&
						!u.search &&
						!u.hash &&
						u.pathname === '/'
					);
				}, 'Use an HTTPS endpoint without credentials or a path'),
			bucket: z
				.string()
				.min(3)
				.max(63)
				.regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/),
			region: z
				.string()
				.min(1)
				.max(64)
				.regex(/^[a-zA-Z0-9-]+$/),
		})
		.strict(),
]);
const secret = z
	.string()
	.min(1)
	.max(512)
	.refine((v) => !/[\0\n\r]/.test(v));
export const backupRepositoryCreateSchema = z
	.object({
		idempotencyKey: z.uuid(),
		serverId: z.uuid(),
		name,
		destination: backupDestinationSchema,
		accessKey: secret.optional(),
		secretKey: secret.optional(),
	})
	.strict()
	.superRefine((v, context) => {
		if (
			v.destination.type === 's3'
				? !v.accessKey || !v.secretKey
				: v.accessKey !== undefined || v.secretKey !== undefined
		)
			context.addIssue({
				code: 'custom',
				message: 'Credentials must match the storage type',
			});
	});
const keep = z.number().int().min(0).max(10000);
export const backupRetentionSchema = z
	.object({ last: keep, hourly: keep, daily: keep, weekly: keep, monthly: keep, yearly: keep })
	.strict()
	.refine((v) => Object.values(v).some((n) => n > 0), 'Retain at least one snapshot');
export const backupLimitsSchema = z
	.object({
		timeout_seconds: z.number().int().min(60).max(480).default(480),
		temporary_bytes: z.number().int().min(1048576).max(1099511627776).default(10737418240),
		upload_kib: z.number().int().min(0).max(1000000).default(0),
		download_kib: z.number().int().min(0).max(1000000).default(0),
	})
	.strict();
export const backupSourceSchema = z
	.object({ resourceType: backupResourceTypeSchema, resourceId: z.uuid() })
	.strict();
export const backupPolicySchema = z
	.object({
		id: z.uuid().optional(),
		name,
		repositoryId: z.uuid(),
		source: backupSourceSchema,
		cron: z.string().min(9).max(120),
		timezone: z
			.string()
			.min(1)
			.max(80)
			.refine((v) => {
				try {
					new Intl.DateTimeFormat('en', { timeZone: v });
					return true;
				} catch {
					return false;
				}
			}, 'Invalid timezone'),
		consistency: z.enum(['offline', 'best_effort']),
		retention: backupRetentionSchema,
		enabled: z.boolean(),
		limits: backupLimitsSchema,
	})
	.strict();
export const backupRequestSchema = z
	.object({
		idempotencyKey: z.uuid(),
		policyId: z.uuid(),
		acknowledgeDowntime: z.boolean().default(false),
	})
	.strict();
export const backupRepositoryCommandSchema = z
	.object({
		idempotencyKey: z.uuid(),
		repositoryId: z.uuid(),
		command: z.enum([
			'inspect',
			'check',
			'check_data',
			'stats',
			'retention_preview',
			'retention_apply',
			'prune',
		]),
		policyId: z.uuid().optional(),
		previewId: z.uuid().optional(),
		confirmName: z.string().optional(),
	})
	.strict();
export const backupRestoreSchema = z
	.object({
		idempotencyKey: z.uuid(),
		snapshotId: z.uuid(),
		mode: z.enum(['test', 'new', 'overwrite', 'files']),
		targetName: z.string().trim().min(1).max(253),
		targetInstanceId: z.uuid().optional(),
		confirmName: z.string().max(253).optional(),
		acknowledgeDataLoss: z.boolean().default(false),
		acknowledgeDowntime: z.boolean().default(false),
	})
	.strict()
	.refine((value) => value.mode === 'overwrite' || value.targetName.length <= 100, {
		path: ['targetName'],
		message: 'Target name is too long',
	});
export const backupSnapshotSchema = z.object({
	id: z.string().regex(/^[a-f0-9]{64}$/),
	time: z.string().max(100),
	tags: z.array(z.string().max(200)).max(16),
	paths: z.array(z.string().max(4096)).max(4),
});
export const backupResultSchema = z
	.object({
		repository_id: z
			.string()
			.regex(/^[a-f0-9]{64}$/)
			.optional(),
		format: z.literal(2).optional(),
		remote: z.boolean().optional(),
		snapshot: backupSnapshotSchema.optional(),
		verification: z.union([backupVerificationSchema, z.literal('files_verified')]).optional(),
		full_data: z.boolean().optional(),
		steps: z.array(z.string().max(100)).max(32).optional(),
		restored_resource_id: z.uuid().optional(),
		restored_docker_id: z.string().min(1).max(100).optional(),
		rollback_volume: z.string().min(1).max(100).optional(),
		rollback_database: z.string().min(1).max(63).optional(),
		rollback_resource_id: z.uuid().optional(),
		verified_files: z.number().int().nonnegative().optional(),
		verified_tables: z.number().int().nonnegative().optional(),
		manifest: z
			.object({
				format: z.literal(1),
				resource_type: backupResourceTypeSchema,
				resource_id: z.uuid(),
				engine_version: z.string().nullable(),
				engine: z.enum(['mariadb', 'postgres']).nullable().optional(),
				routines: z.boolean().optional(),
				events: z.boolean().optional(),
				views: z.boolean().optional(),
				triggers: z.boolean().optional(),
				wordpress_runtime: websiteRuntimeSchema
					.refine((runtime) => runtime.type === 'wordpress')
					.optional(),
				consistency: z.enum(['offline', 'best_effort']),
				files: z
					.array(
						z.enum([
							'files.tar',
							'database.dump',
							'database.sql',
							'configuration.json',
						]),
					)
					.max(4),
				agent_version: z.string().max(40),
			})
			.strict()
			.optional(),
		bytes: z.number().nonnegative().optional(),
		preview: z
			.array(z.string().regex(/^[a-f0-9]{64}$/))
			.max(10000)
			.optional(),
		removed: z
			.array(z.string().regex(/^[a-f0-9]{64}$/))
			.max(1000)
			.optional(),
		pruned: z.literal(true).optional(),
		stats: z
			.object({
				total_size: z.number().nonnegative(),
				total_file_count: z.number().nonnegative().optional(),
				snapshots_count: z.number().nonnegative().optional(),
			})
			.optional(),
	})
	.strict();
export type BackupPolicyInput = z.infer<typeof backupPolicySchema>;
export type BackupSource = z.infer<typeof backupSourceSchema>;
export type BackupDestination = z.infer<typeof backupDestinationSchema>;
