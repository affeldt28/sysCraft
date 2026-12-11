import { z } from 'zod';

export const maintenanceUpdateModeSchema = z.enum(['manual', 'notify', 'auto']);
export type MaintenanceUpdateMode = z.infer<typeof maintenanceUpdateModeSchema>;

export const maintenanceScopeSchema = z.enum(['core', 'plugins', 'themes']);
export type MaintenanceScope = z.infer<typeof maintenanceScopeSchema>;

export const maintenanceTriggerSchema = z.enum(['scheduled', 'manual']);
export type MaintenanceTrigger = z.infer<typeof maintenanceTriggerSchema>;

export const maintenanceRunStatusSchema = z.enum([
	'Pending',
	'Running',
	'Succeeded',
	'Failed',
	'Skipped',
]);
export type MaintenanceRunStatus = z.infer<typeof maintenanceRunStatusSchema>;

export const maintenancePolicyUpsertSchema = z
	.object({
		websiteId: z.uuid(),
		enabled: z.boolean(),
		scheduleCron: z.string().trim().min(5).max(100).default('0 3 * * 0'),
		timezone: z.string().trim().min(1).max(100).default('UTC'),
		coreMode: maintenanceUpdateModeSchema,
		containerAutoUpdate: z.boolean().optional(),
		pluginMode: maintenanceUpdateModeSchema,
		themeMode: maintenanceUpdateModeSchema,
		requireBackup: z.boolean().default(true),
		backupMaxAgeHours: z.number().int().min(1).max(168).default(24),
	})
	.strict();
export type MaintenancePolicyUpsert = z.infer<typeof maintenancePolicyUpsertSchema>;

export const maintenanceRunTriggerSchema = z
	.object({
		idempotencyKey: z.uuid(),
		websiteId: z.uuid(),
		scopes: z
			.array(maintenanceScopeSchema)
			.min(1)
			.max(3)
			.default(['core', 'plugins', 'themes']),
		checkOnly: z.boolean().default(false),
	})
	.strict();
export type MaintenanceRunTrigger = z.infer<typeof maintenanceRunTriggerSchema>;

export const publicMaintenancePolicySchema = z.object({
	id: z.uuid(),
	websiteId: z.uuid(),
	enabled: z.boolean(),
	scheduleCron: z.string(),
	timezone: z.string(),
	coreMode: maintenanceUpdateModeSchema,
	containerAutoUpdate: z.boolean().default(false),
	pluginMode: maintenanceUpdateModeSchema,
	themeMode: maintenanceUpdateModeSchema,
	requireBackup: z.boolean(),
	backupMaxAgeHours: z.number().int(),
	lastRunAt: z.string().nullable(),
	nextRunAt: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type PublicMaintenancePolicy = z.infer<typeof publicMaintenancePolicySchema>;

export const publicMaintenanceRunSchema = z.object({
	id: z.uuid(),
	websiteId: z.uuid(),
	websiteName: z.string().optional(),
	primaryDomain: z.string().optional(),
	policyId: z.uuid().nullable(),
	trigger: maintenanceTriggerSchema,
	status: maintenanceRunStatusSchema,
	scopes: z.array(z.string()),
	operationIds: z.array(z.string()),
	summary: z.string().nullable(),
	errorMessage: z.string().nullable(),
	startedAt: z.string(),
	completedAt: z.string().nullable(),
	createdAt: z.string(),
});
export type PublicMaintenanceRun = z.infer<typeof publicMaintenanceRunSchema>;

export const notificationCategorySchema = z.enum([
	'maintenance',
	'deployment',
	'security',
	'system',
]);
export const notificationSeveritySchema = z.enum(['info', 'warning', 'critical']);

export const publicNotificationSchema = z.object({
	id: z.uuid(),
	category: notificationCategorySchema,
	severity: notificationSeveritySchema,
	resourceType: z.string().nullable(),
	resourceId: z.string().nullable(),
	title: z.string(),
	message: z.string(),
	read: z.boolean(),
	createdAt: z.string(),
	readAt: z.string().nullable(),
});
export type PublicNotification = z.infer<typeof publicNotificationSchema>;
