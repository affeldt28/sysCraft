import { z } from 'zod';

export const serverConnectionStateSchema = z.enum([
	'Online',
	'Offline',
	'Degraded',
	'Stale',
	'Unknown',
]);
export type ServerConnectionState = z.infer<typeof serverConnectionStateSchema>;

export const agentCapabilitiesSchema = z
	.object({
		protocolVersion: z.string().min(1).max(32),
		agentVersion: z.string().min(1).max(40),
		docker: z.boolean(),
		hosting: z.boolean(),
		proxy: z.boolean(),
		databases: z.boolean(),
		backups: z.boolean(),
		security: z.boolean(),
		updates: z.boolean().default(true),
		architecture: z.string().max(64).optional(),
		os: z.string().max(128).optional(),
	})
	.strict();
export type AgentCapabilities = z.infer<typeof agentCapabilitiesSchema>;

export const labelKeySchema = z
	.string()
	.trim()
	.min(1)
	.max(63)
	.regex(/^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/);

export const labelValueSchema = z
	.string()
	.trim()
	.min(1)
	.max(63)
	.regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,61}[a-zA-Z0-9])?$/);

export const serverLabelsSchema = z
	.record(labelKeySchema, labelValueSchema)
	.refine((labels) => Object.keys(labels).length <= 32, 'At most 32 labels per server');

export const serverGroupCreateSchema = z
	.object({
		name: z.string().trim().min(1).max(80),
		description: z.string().trim().max(300).default(''),
	})
	.strict();

export const serverGroupRenameSchema = z
	.object({
		groupId: z.uuid(),
		name: z.string().trim().min(1).max(80),
		description: z.string().trim().max(300).optional(),
	})
	.strict();

export const enrollmentTokenCreateSchema = z
	.object({
		serverName: z.string().trim().min(1).max(100),
		expectedHostname: z
			.string()
			.trim()
			.min(1)
			.max(253)
			.regex(/^[a-zA-Z0-9._:-]+$/)
			.optional(),
		groupId: z.uuid().optional(),
		labels: serverLabelsSchema.default({}),
		expiresMinutes: z.number().int().min(5).max(60).default(15),
		reEnrollServerId: z.uuid().optional(),
	})
	.strict();

export const agentEnrollRequestSchema = z
	.object({
		token: z.string().regex(/^[a-f0-9]{64}$/),
		identity: z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/),
		hostname: z
			.string()
			.trim()
			.min(1)
			.max(253)
			.regex(/^[a-zA-Z0-9._:-]+$/),
		capabilities: agentCapabilitiesSchema,
	})
	.strict();

export const agentHeartbeatSchema = z
	.object({
		identity: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
		timestamp: z.number().int().nonnegative(),
		capabilities: agentCapabilitiesSchema,
		dockerAvailable: z.boolean(),
		cpuCores: z.number().int().nonnegative().nullable().optional(),
		cpuPercent: z.number().min(0).max(100).nullable().optional(),
		memoryPercent: z.number().min(0).max(100).nullable().optional(),
		diskPercent: z.number().min(0).max(100).nullable().optional(),
		memoryTotalBytes: z.number().nonnegative().nullable().optional(),
		memoryAvailableBytes: z.number().nonnegative().nullable().optional(),
		diskTotalBytes: z.number().nonnegative().nullable().optional(),
		diskAvailableBytes: z.number().nonnegative().nullable().optional(),
		runningContainers: z.number().int().nonnegative().nullable().optional(),
	})
	.strict();

export const placementModeSchema = z.enum(['manual', 'assisted', 'automatic']);
export type PlacementMode = z.infer<typeof placementModeSchema>;

export const placementRequestSchema = z
	.object({
		mode: placementModeSchema.default('assisted'),
		workloadType: z.enum(['wordpress', 'database', 'container']),
		workloadName: z.string().trim().min(1).max(120).default('workload'),
		manualServerId: z.uuid().optional(),
		requiredCapabilities: z
			.array(z.enum(['docker', 'hosting', 'proxy', 'databases', 'backups', 'security']))
			.max(6)
			.default(['docker']),
		labelSelectors: serverLabelsSchema.default({}),
		groupId: z.uuid().optional(),
		cpuCores: z.number().min(0.1).max(64).default(1),
		memoryMib: z.number().int().min(64).max(131072).default(512),
		storageMib: z.number().int().min(0).max(10485760).default(1024),
	})
	.strict();

export const verifiedAgentReleaseSchema = z
	.object({
		version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/),
		protocolVersion: z.literal('v1'),
		architecture: z.enum(['x86_64', 'aarch64']),
		sha256: z.string().regex(/^[a-f0-9]{64}$/),
		signature: z.string().regex(/^[a-f0-9]{64,128}$/),
		releaseTag: z.string().regex(/^v[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/),
		downloadUrl: z.string().url().optional(),
	})
	.strict();
export type VerifiedAgentRelease = z.infer<typeof verifiedAgentReleaseSchema>;

export const fleetOperationCreateSchema = z
	.object({
		type: z.enum([
			'reconcile_status',
			'rotate_credentials',
			'agent_update',
			'security_sync',
			'proxy_check',
		]),
		serverIds: z.array(z.uuid()).min(1).max(100),
		concurrencyLimit: z.number().int().min(1).max(10).default(2),
		rolloutStrategy: z.enum(['staggered', 'canary', 'parallel']).default('staggered'),
		release: verifiedAgentReleaseSchema.optional(),
		idempotencyKey: z.uuid(),
	})
	.strict();
export type FleetOperationCreate = z.infer<typeof fleetOperationCreateSchema>;

export const agentEndpointReferenceSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);

export const serverRegistrationSchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		hostname: z
			.string()
			.trim()
			.min(1)
			.max(253)
			.refine(
				(value) => /^[a-zA-Z0-9._-]+$/.test(value) || z.ipv6().safeParse(value).success,
			),
		endpointRef: agentEndpointReferenceSchema,
	})
	.strict();
export type ServerRegistration = z.infer<typeof serverRegistrationSchema>;
