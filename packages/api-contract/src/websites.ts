import { z } from 'zod';

export const websiteHostnameSchema = z
	.string()
	.trim()
	.max(1024)
	.transform((hostname, context) => {
		// Admit only a hostname before invoking the WHATWG IDNA conversion.
		if (/^[a-zA-Z0-9.\u0080-\u{10FFFF}-]+$/u.test(hostname)) {
			try {
				return new URL(`https://${hostname}/`).hostname.replace(/\.$/, '');
			} catch {
				// Report invalid IDNA through the same schema validation path.
			}
		}
		context.addIssue({ code: 'custom', message: 'Invalid hostname' });
		return z.NEVER;
	})
	.pipe(
		z
			.string()
			.regex(
				/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
			),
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
export const repositoryPathSchema = z
	.string()
	.max(200)
	.refine(
		(value) => value === '.' || /^[a-zA-Z0-9_-]+(?:[./-][a-zA-Z0-9_-]+)*$/.test(value),
		'Use a relative repository path without parent traversal.',
	);
export const githubDeploymentSchema = z
	.object({
		installation_id: z.number().int().positive(),
		repository_id: z.number().int().positive(),
		repository: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
		branch: z
			.string()
			.min(1)
			.max(200)
			.regex(/^[a-zA-Z0-9_./-]+$/)
			.refine((v) => !v.startsWith('-') && !v.includes('..')),
		root: repositoryPathSchema.default('.'),
		build_image: z
			.string()
			.regex(/^[a-zA-Z0-9][a-zA-Z0-9./_:@-]{0,199}$/)
			.default('node:24-bookworm-slim'),
		build_command: z.string().min(1).max(2000).default('npm ci && npm run build'),
		output: repositoryPathSchema.default('dist'),
		compose_file: repositoryPathSchema.default('compose.yaml'),
		service: z
			.string()
			.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/)
			.default('web'),
		port: z.number().int().min(1).max(65535).default(3000),
		auto_deploy: z.boolean().default(true),
	})
	.strict();
export const websiteRuntimeSchema = z
	.object({
		type: z.enum(['wordpress', 'github-static', 'github-compose']),
		github: githubDeploymentSchema.optional(),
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
	)
	.refine((value) => (value.type === 'wordpress' ? !value.github : Boolean(value.github)), {
		message: 'GitHub deployments require repository configuration.',
	});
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
		adminUsername: z
			.string()
			.regex(/^[a-zA-Z][a-zA-Z0-9_.-]{2,59}$/)
			.optional(),
		adminEmail: z.email().max(254).optional(),
		adminPassword: z
			.string()
			.min(16)
			.max(128)
			.refine(
				(value) => !value.includes('\0') && !value.includes('\n') && !value.includes('\r'),
			)
			.optional(),
		language: z.enum(['en_US', 'de_DE', 'fr_FR', 'es_ES', 'it_IT', 'nl_NL']).default('en_US'),
	})
	.strict()
	.refine((value) => value.developmentHostname !== value.hostname, {
		message: 'Hostnames must be different.',
	})
	.refine(
		(value) =>
			value.runtime.type !== 'wordpress' ||
			Boolean(value.adminUsername && value.adminEmail && value.adminPassword),
		{
			message: 'WordPress administrator credentials are required.',
		},
	);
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
		command: z.enum([
			'start',
			'stop',
			'restart',
			'retry',
			'redeploy',
			'delete',
			'configure',
			'wordpress',
			'domain',
		]),
		domainChange: z
			.object({
				action: z.enum([
					'add',
					'remove',
					'promote',
					'request_certificate',
					'disable_tls',
					'use_https',
					'use_http',
					'set_redirect',
					'set_cross_site_redirect',
					'clear_redirect',
				]),
				hostname: websiteHostnameSchema,
				permanent: z.boolean().optional(),
				target_website_id: z.uuid().optional(),
			})
			.strict()
			.refine(
				(change) =>
					change.action === 'promote' ||
					['set_redirect', 'set_cross_site_redirect'].includes(change.action) ===
						(change.permanent !== undefined),
				'Select a temporary or permanent redirect for this operation.',
			)
			.refine(
				(change) =>
					(change.action === 'set_cross_site_redirect') ===
					Boolean(change.target_website_id),
				'Select a destination website.',
			)
			.optional(),
		wordpressCommand: wordpressCommandSchema.optional(),
		slug: wordpressSlugSchema.optional(),
		purgeData: z.boolean().default(false),
		purgeDatabase: z.boolean().default(false),
		acknowledgeNoBackup: z.boolean().default(false),
		runtime: websiteRuntimeSchema.optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		if ((value.command === 'domain') !== Boolean(value.domainChange))
			ctx.addIssue({
				code: 'custom',
				message: 'Select a domain change for a domain operation.',
			});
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
	restored_resource_id: z.uuid().optional(),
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
	primary_https: z.boolean().optional(),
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
	deployment: z
		.object({ commit: z.string(), services: z.array(z.string()) })
		.nullable()
		.optional(),
});
