import { z } from 'zod';
import { websiteHostnameSchema } from './shared';

export const environmentTypeSchema = z.enum(['production', 'staging', 'development']);
export type EnvironmentType = z.infer<typeof environmentTypeSchema>;

export const environmentAccessModeSchema = z.enum([
	'public',
	'basic_auth',
	'ip_allowlist',
	'basic_auth_and_ip',
]);
export type EnvironmentAccessMode = z.infer<typeof environmentAccessModeSchema>;

export const environmentUpsertSchema = z
	.object({
		websiteId: z.uuid(),
		name: environmentTypeSchema,
		label: z.string().trim().min(1).max(80).optional(),
		domains: z.array(websiteHostnameSchema).max(20).default([]),
		cpuCores: z.number().min(0.1).max(16).optional(),
		memoryMib: z.number().int().min(256).max(16384).optional(),
		accessMode: environmentAccessModeSchema.default('public'),
		allowedCidrs: z
			.array(
				z
					.string()
					.trim()
					.regex(/^[0-9a-fA-F.:/]{3,64}$/, 'Use valid IP or CIDR notation.'),
			)
			.max(32)
			.default([]),
		autoDeployBranch: z
			.string()
			.trim()
			.min(1)
			.max(120)
			.regex(/^[a-zA-Z0-9_./-]+$/)
			.refine((v) => !v.startsWith('-') && !v.includes('..'))
			.optional(),
	})
	.strict();
export type EnvironmentUpsert = z.infer<typeof environmentUpsertSchema>;

export const environmentVariableUpsertSchema = z
	.object({
		environmentId: z.uuid(),
		key: z
			.string()
			.regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'Use uppercase environment variable identifiers.'),
		value: z
			.string()
			.max(8192)
			.refine((v) => !v.includes('\0'), 'Null bytes are not allowed in variables.'),
		isSecret: z.boolean().default(false),
	})
	.strict();
export type EnvironmentVariableUpsert = z.infer<typeof environmentVariableUpsertSchema>;

export const environmentApplySchema = z
	.object({
		idempotencyKey: z.uuid(),
		environmentId: z.uuid(),
	})
	.strict();
export type EnvironmentApply = z.infer<typeof environmentApplySchema>;

export const publicEnvironmentVariableSchema = z.object({
	id: z.uuid(),
	environmentId: z.uuid(),
	key: z.string(),
	isSecret: z.boolean(),
	value: z.string().nullable(),
	hasValue: z.boolean(),
	fingerprint: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type PublicEnvironmentVariable = z.infer<typeof publicEnvironmentVariableSchema>;

export const publicEnvironmentSchema = z.object({
	id: z.uuid(),
	websiteId: z.uuid(),
	name: environmentTypeSchema,
	label: z.string(),
	domains: z.array(z.string()),
	cpuCores: z.number().nullable(),
	memoryMib: z.number().int().nullable(),
	accessMode: environmentAccessModeSchema,
	allowedCidrs: z.array(z.string()),
	autoDeployBranch: z.string().nullable(),
	pendingRestart: z.boolean(),
	lastAppliedAt: z.string().nullable(),
	variables: z.array(publicEnvironmentVariableSchema),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type PublicEnvironment = z.infer<typeof publicEnvironmentSchema>;
