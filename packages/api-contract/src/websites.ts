import { z } from 'zod';

export const websiteHostnameSchema = z
	.string()
	.trim()
	.toLowerCase()
	.max(253)
	.regex(
		/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
	);
export const phpRuntimeSchema = z
	.object({
		version: z.enum(['8.3', '8.4']),
		memory_mib: z.number().int().min(32).max(2048),
		upload_mib: z.number().int().min(2).max(512),
		execution_seconds: z.number().int().min(30).max(300),
		opcache: z.boolean(),
	})
	.strict();
export const websiteRuntimeSchema = z
	.object({
		type: z.literal('wordpress'),
		version_policy: z.literal('stable'),
		php: phpRuntimeSchema,
		cpu_cores: z.number().min(0.1).max(16),
		memory_mib: z.number().int().min(256).max(16384),
		restart_policy: z.enum(['unless-stopped', 'always', 'on-failure', 'no']),
	})
	.strict()
	.refine(
		(value) =>
			value.php.memory_mib <= value.memory_mib - 64 &&
			value.php.upload_mib <= value.php.memory_mib,
		{
			message:
				'PHP memory must leave 64 MiB for the runtime and uploads must fit in PHP memory.',
		},
	);
export const websiteCreateSchema = z
	.object({
		idempotencyKey: z.uuid(),
		name: z.string().trim().min(1).max(100),
		title: z.string().trim().min(1).max(160),
		description: z.string().max(500).default(''),
		serverId: z.uuid(),
		hostname: websiteHostnameSchema,
		developmentHostname: websiteHostnameSchema.optional(),
		runtime: websiteRuntimeSchema,
		adminUsername: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{2,59}$/),
		adminEmail: z.email().max(254),
		adminPassword: z
			.string()
			.min(16)
			.max(128)
			.refine(
				(value) => !value.includes('\0') && !value.includes('\n') && !value.includes('\r'),
			),
		language: z.enum(['en_US', 'de_DE', 'fr_FR', 'es_ES', 'it_IT', 'nl_NL']),
	})
	.strict()
	.refine((value) => value.developmentHostname !== value.hostname, {
		message: 'Hostnames must be different.',
	});
export const wordpressCommandSchema = z.enum([
	'info',
	'core_check',
	'core_update',
	'plugin_activate',
	'plugin_deactivate',
	'plugin_update',
	'plugins_update',
	'theme_activate',
	'theme_update',
	'themes_update',
]);
export const wordpressSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);
export const websiteCommandSchema = z
	.object({
		id: z.uuid(),
		idempotencyKey: z.uuid(),
		command: z.enum(['start', 'stop', 'restart', 'retry', 'delete', 'configure', 'wordpress']),
		wordpressCommand: wordpressCommandSchema.optional(),
		slug: wordpressSlugSchema.optional(),
		purgeData: z.boolean().default(false),
		purgeDatabase: z.boolean().default(false),
		acknowledgeNoBackup: z.boolean().default(false),
		runtime: websiteRuntimeSchema.optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		if ((value.purgeData || value.purgeDatabase) && value.command !== 'delete')
			ctx.addIssue({
				code: 'custom',
				message: 'Data removal is only allowed when deleting a website',
			});
		if (value.command !== 'wordpress' && (value.wordpressCommand || value.slug))
			ctx.addIssue({
				code: 'custom',
				message: 'WordPress arguments require a WordPress operation',
			});
		if (value.command === 'wordpress' && !value.wordpressCommand)
			ctx.addIssue({ code: 'custom', message: 'Select a WordPress command' });
		if (
			value.wordpressCommand &&
			[
				'plugin_activate',
				'plugin_deactivate',
				'plugin_update',
				'theme_activate',
				'theme_update',
			].includes(value.wordpressCommand) &&
			!value.slug
		)
			ctx.addIssue({ code: 'custom', message: 'Select a plugin or theme' });
		if (
			(value.purgeData ||
				value.purgeDatabase ||
				value.wordpressCommand?.includes('update') ||
				value.command === 'configure') &&
			!value.acknowledgeNoBackup
		)
			ctx.addIssue({
				code: 'custom',
				message: 'Acknowledge that no automatic recovery point exists.',
			});
		if (value.runtime && value.command !== 'configure')
			ctx.addIssue({
				code: 'custom',
				message: 'Runtime settings require a configuration operation',
			});
		if (
			value.slug &&
			![
				'plugin_activate',
				'plugin_deactivate',
				'plugin_update',
				'theme_activate',
				'theme_update',
			].includes(value.wordpressCommand ?? '')
		)
			ctx.addIssue({
				code: 'custom',
				message: 'This command does not accept a plugin or theme identifier',
			});
		if (value.command === 'configure' && !value.runtime)
			ctx.addIssue({ code: 'custom', message: 'Runtime configuration is required' });
	});
export type WebsiteRuntime = z.infer<typeof websiteRuntimeSchema>;
export type WebsiteCreate = z.infer<typeof websiteCreateSchema>;
export type WebsiteCommand = z.infer<typeof websiteCommandSchema>;
export const websiteObservationSchema = z.object({
	status: z.enum([
		'provisioning',
		'running',
		'stopped',
		'unhealthy',
		'missing',
		'deleted',
		'unavailable',
	]),
	healthy: z.boolean().nullable(),
	container_id: z.string().nullable(),
	volume_id: z.string().nullable(),
	network_id: z.string().nullable(),
	database_name: z.string(),
	database_user: z.string(),
	http_port: z.number().int(),
	runtime: websiteRuntimeSchema,
	steps: z.array(z.string()),
	wordpress: z
		.object({
			version: z.string(),
			core_updates: z.array(z.string()).optional(),
			plugins: z.array(
				z.object({
					name: z.string(),
					status: z.string(),
					version: z.string(),
					update: z.string(),
					update_version: z.string(),
				}),
			),
			themes: z.array(
				z.object({
					name: z.string(),
					status: z.string(),
					version: z.string(),
					update: z.string(),
					update_version: z.string(),
				}),
			),
		})
		.nullable(),
	drift: z.array(z.string()),
	retained_data: z.boolean(),
	retained_database: z.boolean(),
});
