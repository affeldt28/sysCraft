export type AgentStatus = z.infer<typeof agentIdentitySchema>;
export interface ApiError {
	error: { code: string; message: string };
}
export type AgentConnection =
	| { state: 'Connected'; agent: AgentStatus }
	| { state: 'Unavailable' | 'Unauthorized'; agent?: never };
export function isAgentStatus(value: unknown): value is AgentStatus {
	return agentIdentitySchema.safeParse(value).success;
}

// v1 infrastructure responses; unknown/malformed agent payloads never reach the UI.
import { z } from 'zod';

const measurement = z.number().finite().nonnegative().nullable();
const percentage = z.number().min(0).max(100).nullable();
export const agentIdentitySchema = z.object({
	api_version: z.literal('v1'),
	status: z.literal('healthy'),
	service: z.literal('syscraft-agent'),
	version: z.string().min(1).max(40),
	identity: z.string().min(1).max(64),
});
export const systemInfoSchema = z.object({
	hostname: z.string().nullable(),
	os: z.string().nullable(),
	kernel: z.string().nullable(),
	architecture: z.string(),
	cpu_model: z.string().nullable(),
	logical_cpus: z.number().int().nonnegative(),
	total_memory_bytes: z.number().nonnegative(),
	available_memory_bytes: z.number().nonnegative(),
	uptime_seconds: z.number().nonnegative(),
	agent_version: z.string(),
});
export const systemMetricsSchema = z.object({
	timestamp: z.number().int().nonnegative(),
	cpu_percent: percentage,
	memory_percent: percentage,
	disk_percent: percentage,
	memory_used_bytes: measurement,
	memory_total_bytes: measurement,
	network_rx_bytes_per_second: measurement,
	network_tx_bytes_per_second: measurement,
});
export const diskSchema = z.object({
	device: z.string(),
	mount_point: z.string(),
	filesystem: z.string(),
	total_bytes: z.number().nonnegative(),
	available_bytes: z.number().nonnegative(),
	used_bytes: z.number().nonnegative(),
});
export const servicesSchema = z.object({
	status: z.enum(['available', 'unavailable', 'unsupported']),
	services: z
		.array(
			z.object({
				name: z.string(),
				active_state: z.string().nullable(),
				sub_state: z.string().nullable(),
			}),
		)
		.max(5),
});
export const containerSchema = z.object({
	id: z.string().regex(/^[a-fA-F0-9]{12,64}$/),
	name: z.string(),
	image: z.string(),
	status: z.string(),
	state: z.string(),
	created: z.number().nullable(),
	ports: z
		.array(
			z.object({
				IP: z.string().optional(),
				PrivatePort: z.number().optional(),
				PublicPort: z.number().optional(),
				Type: z.string().optional(),
			}),
		)
		.nullable(),
	labels: z.record(z.string(), z.string()),
	health: z.string().nullable(),
});
export const containersSchema = z.object({
	status: z.literal('available'),
	containers: z.array(containerSchema).max(1000),
});
export const containerDetailSchema = z.object({
	id: z.string(),
	name: z.string(),
	image: z.string(),
	state: z.object({
		status: z.string().nullable(),
		running: z.boolean().nullable(),
		started_at: z.string().nullable(),
		health: z.string().nullable(),
	}),
	environment: z.array(z.string()).nullable(),
	labels: z.record(z.string(), z.string()),
	restart_policy: z.string().nullable(),
	networks: z.array(z.object({ name: z.string(), ip_address: z.string().nullable() })).nullable(),
	mounts: z
		.array(
			z.object({
				type: z.string().nullable(),
				destination: z.string().nullable(),
				read_write: z.boolean().nullable(),
			}),
		)
		.nullable(),
	limits: z.object({ memory_bytes: measurement, nano_cpus: measurement }),
});
export const containerStatsSchema = z.object({
	timestamp: z.string().nullable(),
	cpu_percent: measurement,
	memory_used_bytes: measurement,
	memory_limit_bytes: measurement,
	network_rx_bytes: measurement,
	network_tx_bytes: measurement,
	block_read_bytes: measurement,
	block_write_bytes: measurement,
});
export const containerLogsSchema = z.object({
	entries: z
		.array(z.object({ stream: z.enum(['stdout', 'stderr', 'console']), message: z.string() }))
		.max(1000),
	truncated: z.boolean(),
});
export type SystemInfo = z.infer<typeof systemInfoSchema>;
export type SystemMetrics = z.infer<typeof systemMetricsSchema>;
export type LiveContainer = z.infer<typeof containerSchema>;
export type ContainerDetails = z.infer<typeof containerDetailSchema>;
export type ContainerStats = z.infer<typeof containerStatsSchema>;
export type ContainerLogs = z.infer<typeof containerLogsSchema>;

export * from './backups';
export * from './databases';
export * from './environments';
export * from './fleet';
export * from './git-deployments';
export * from './host-packages';
export * from './maintenance';
export * from './operations';
export * from './projects';
export * from './proxy';
export * from './rbac';
export * from './security';
export * from './version';
export * from './website-files';
export * from './websites';
