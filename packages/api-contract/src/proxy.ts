import { z } from 'zod';

export const proxySettingsSchema = z
	.object({
		http_port: z.number().int().min(1).max(65535),
		https_port: z.number().int().min(1).max(65535),
		access_logs: z.boolean(),
		acme: z
			.object({
				email: z.email().max(254),
				environment: z.enum(['staging', 'production']),
			})
			.strict()
			.optional(),
	})
	.strict()
	.refine((v) => v.http_port !== v.https_port, 'HTTP and HTTPS ports must differ')
	.refine(
		(v) => !v.acme || (v.http_port === 80 && v.https_port === 443),
		'ACME requires HTTP port 80 and HTTPS port 443',
	);
export const proxyCommandSchema = z
	.object({
		serverId: z.uuid(),
		idempotencyKey: z.uuid(),
		command: z.enum(['install', 'migrate', 'start', 'stop', 'restart']),
		settings: proxySettingsSchema.optional(),
	})
	.strict()
	.refine(
		(v) => ['install', 'migrate'].includes(v.command) === Boolean(v.settings),
		'Installation and migration require settings',
	);
export const proxyObservationSchema = z.object({
	installed: z.boolean(),
	status: z.enum(['not_installed', 'running', 'stopped']),
	resource_id: z.uuid(),
	docker_id: z.string().optional(),
	image: z.string().nullable().optional(),
	version: z.string().nullable().optional(),
	acme_environment: z.enum(['staging', 'production']).nullable().optional(),
	observation: z.enum(['available', 'unavailable']).optional(),
	routers: z
		.array(
			z.object({
				name: z.string(),
				rule: z.string().nullable(),
				status: z.string().nullable(),
				service: z.string().nullable(),
				entry_points: z.array(z.string()).nullable(),
				redirect_permanent: z.boolean().nullable().optional(),
				redirect_target: z.string().max(300).nullable().optional(),
				cert_resolver: z.string().nullable().optional(),
				errors: z.array(z.string()).nullable(),
			}),
		)
		.max(1000)
		.optional(),
	ports: z
		.record(
			z.string(),
			z.array(z.object({ HostIp: z.string(), HostPort: z.string() })).nullable(),
		)
		.nullable()
		.optional(),
});
export type ProxyCommand = z.infer<typeof proxyCommandSchema>;
