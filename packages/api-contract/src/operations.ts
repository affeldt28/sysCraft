import { z } from 'zod';
export const resourceName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/);
export const imageReference = z
	.string()
	.min(1)
	.max(255)
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]*$/);
export const limitsSchema = z
	.object({
		nano_cpus: z.number().int().min(10_000_000).max(256_000_000_000),
		memory_bytes: z
			.number()
			.int()
			.min(6 * 1024 * 1024)
			.max(1024 ** 4),
	})
	.strict();
export const containerConfigSchema = z
	.object({
		name: resourceName,
		image: imageReference,
		command: z
			.array(
				z
					.string()
					.max(4096)
					.refine((v) => !v.includes('\0')),
			)
			.max(64)
			.default([]),
		environment: z
			.record(
				z.string().regex(/^[a-zA-Z0-9_]{1,128}$/),
				z
					.string()
					.max(8192)
					.refine((v) => !v.includes('\0')),
			)
			.refine((v) => Object.keys(v).length <= 100)
			.default({}),
		ports: z
			.array(
				z
					.object({
						host: z.number().int().min(1).max(65535),
						container: z.number().int().min(1).max(65535),
						protocol: z.enum(['tcp', 'udp']),
					})
					.strict(),
			)
			.max(32)
			.refine((v) => new Set(v.map((p) => `${p.host}/${p.protocol}`)).size === v.length)
			.default([]),
		mounts: z
			.array(
				z
					.object({
						resource_id: z.uuid(),
						destination: z
							.string()
							.startsWith('/')
							.max(256)
							.refine(
								(v) =>
									v !== '/' &&
									!v.includes('..') &&
									!v.includes('docker.sock') &&
									!v.includes('\0'),
							),
						read_only: z.boolean(),
					})
					.strict(),
			)
			.max(32)
			.default([]),
		networks: z.array(z.uuid()).max(8).default([]),
		restart_policy: z
			.enum(['no', 'always', 'unless-stopped', 'on-failure'])
			.default('unless-stopped'),
		limits: limitsSchema,
		healthcheck: z
			.array(
				z
					.string()
					.max(1024)
					.refine((v) => !v.includes('\0')),
			)
			.max(32)
			.default([]),
		labels: z
			.record(
				z
					.string()
					.max(128)
					.refine((v) => !v.startsWith('io.syscraft.')),
				z.string().max(256),
			)
			.refine((v) => Object.keys(v).length <= 20)
			.default({}),
	})
	.strict();
export const actionSchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('container_create'), config: containerConfigSchema }).strict(),
	...(
		[
			'container_start',
			'container_stop',
			'container_restart',
			'container_delete',
			'image_delete',
			'volume_delete',
			'network_delete',
		] as const
	).map((action) => z.object({ action: z.literal(action) }).strict()),
	z.object({ action: z.literal('container_resources'), limits: limitsSchema }).strict(),
	z
		.object({
			action: z.literal('image_pull'),
			reference: imageReference,
			credential_ref: resourceName.nullable().default(null),
		})
		.strict(),
	z.object({ action: z.literal('volume_create'), name: resourceName }).strict(),
	z.object({ action: z.literal('network_create'), name: resourceName }).strict(),
	z.object({ action: z.literal('network_connect'), container_resource_id: z.uuid() }).strict(),
	z.object({ action: z.literal('network_disconnect'), container_resource_id: z.uuid() }).strict(),
]);
export const operationInputSchema = z
	.object({
		serverId: z.uuid(),
		resourceId: z.uuid().optional(),
		idempotencyKey: z.uuid(),
		request: actionSchema,
	})
	.strict();
export const receiptSchema = z.object({
	id: z.uuid(),
	resource_id: z.uuid(),
	status: z.enum(['Pending', 'Running', 'Succeeded', 'Failed', 'Cancelled', 'Interrupted']),
	progress: z.number().int().min(0).max(100),
	code: z.string().nullable(),
	docker_id: z.string().nullable(),
	digest: z.string().nullable(),
	manual_intervention: z.boolean(),
	fingerprint: z.string(),
	result: z.unknown().optional(),
});
export type DockerAction = z.infer<typeof actionSchema>;
export type OperationInput = z.infer<typeof operationInputSchema>;
export const inventorySchema = z.object({
	items: z
		.array(
			z.object({
				id: z.string(),
				name: z.string(),
				kind: z.enum(['image', 'volume', 'network']),
				tags: z.array(z.string()),
				size: z.number().nullable(),
				created: z.string().nullable(),
				driver: z.string().nullable(),
				mountpoint: z.string().nullable(),
				subnets: z.array(z.string()),
				containers: z.array(z.string()),
				labels: z.record(z.string(), z.string()),
			}),
		)
		.max(1000),
});
