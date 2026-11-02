import { z } from 'zod';

export const securityHealthSchema = z.enum([
	'not_configured',
	'unavailable',
	'unauthorized',
	'invalid_response',
	'reachable',
	'unknown',
]);
export const securityPolicySchema = z
	.object({
		name: z.string().trim().min(1).max(100),
		remediation: z.boolean(),
		appsec: z.enum(['disabled', 'blocking']),
		failurePolicy: z.enum(['open', 'closed']),
		trustedProxyNetworks: z.array(z.cidrv4().or(z.cidrv6())).max(100),
		remediationExclusions: z
			.array(z.ipv4().or(z.ipv6()).or(z.cidrv4()).or(z.cidrv6()))
			.max(100)
			.default([]),
		detectionAllowlist: z
			.array(z.ipv4().or(z.ipv6()).or(z.cidrv4()).or(z.cidrv6()))
			.max(100)
			.default([]),
		administrationNetworks: z
			.array(z.ipv4().or(z.ipv6()).or(z.cidrv4()).or(z.cidrv6()))
			.max(100)
			.default([]),
		routeAllowlist: z
			.array(z.ipv4().or(z.ipv6()).or(z.cidrv4()).or(z.cidrv6()))
			.max(100)
			.default([]),
		secureHeaders: z.boolean().default(false),
		rateAverage: z.number().int().min(0).max(10000).default(0),
		rateBurst: z.number().int().min(0).max(20000).default(0),
	})
	.strict()
	.superRefine((policy, context) => {
		if (policy.appsec === 'blocking' && !policy.remediation)
			context.addIssue({
				code: 'custom',
				path: ['appsec'],
				message: 'AppSec requires the shared remediation middleware.',
			});
		if (policy.rateAverage > 0 && policy.rateBurst < policy.rateAverage)
			context.addIssue({
				code: 'custom',
				path: ['rateBurst'],
				message: 'Burst allowance must be at least the average request rate.',
			});
	});
/** Starting points for review; no preset promises complete protection. Network exceptions stay explicit. */
export const securityPolicyPresets = {
	Basic: {
		name: 'Basic',
		remediation: true,
		appsec: 'disabled',
		failurePolicy: 'closed',
		secureHeaders: true,
		rateAverage: 50,
		rateBurst: 100,
	},
	Standard: {
		name: 'Standard',
		remediation: true,
		appsec: 'blocking',
		failurePolicy: 'closed',
		secureHeaders: true,
		rateAverage: 30,
		rateBurst: 60,
	},
	Strict: {
		name: 'Strict',
		remediation: true,
		appsec: 'blocking',
		failurePolicy: 'closed',
		secureHeaders: true,
		rateAverage: 10,
		rateBurst: 20,
	},
} as const;
export const securityDecisionSchema = z
	.object({
		id: z.number().int().nonnegative().safe(),
		duration: z.string().max(100),
		origin: z.string().max(100),
		scenario: z.string().max(500),
		scope: z.string().max(100),
		type: z.string().max(100),
		value: z.string().max(200),
		simulated: z.boolean(),
		until: z.string().max(100).nullable(),
	})
	.strict();
export const securityObservationSchema = z
	.object({
		discovery: z.enum(['available', 'unavailable']),
		containers: z
			.array(
				z
					.object({
						id: z.string().regex(/^[a-f0-9]{64}$/),
						image: z.string().max(300),
						state: z.string().max(50),
						ownership: z.literal('external_read_only'),
					})
					.strict(),
			)
			.max(100),
		lapi: securityHealthSchema,
		engine: z.literal('unknown'),
		acquisition: z.literal('unknown'),
		enforcement: z.literal('unknown'),
		appsec: z.literal('unknown'),
		decisions: z.array(securityDecisionSchema).max(1000),
	})
	.strict();
export type SecurityPolicy = z.infer<typeof securityPolicySchema>;
export type SecurityObservation = z.infer<typeof securityObservationSchema>;

const securityMutationBase = z.object({ idempotencyKey: z.uuid(), serverId: z.uuid() });
export const securityCommandSchema = z.discriminatedUnion('command', [
	securityMutationBase
		.extend({
			command: z.literal('rotate_key'),
			expectedRevision: z.number().int().positive().max(1000000),
			acknowledgeRestart: z.literal(true),
		})
		.strict(),
	securityMutationBase
		.extend({
			command: z.literal('recover'),
			recoveryOf: z.uuid(),
			acknowledgeRestart: z.literal(true),
		})
		.strict(),
	securityMutationBase.extend({ command: z.literal('install') }).strict(),
	securityMutationBase
		.extend({
			command: z.literal('configure'),
			policy: securityPolicySchema,
			expectedRevision: z.number().int().min(0).max(1000000),
			protectedSites: z.array(z.uuid()).max(1000),
			exclusions: z.array(z.uuid()).max(1000),
			protectAll: z.boolean(),
			acknowledgeRestart: z.literal(true),
		})
		.strict(),
	securityMutationBase
		.extend({
			command: z.literal('block'),
			target: z.ipv4().or(z.ipv6()).or(z.cidrv4()).or(z.cidrv6()),
			seconds: z.number().int().min(60).max(604800),
			reason: z
				.string()
				.trim()
				.min(1)
				.max(200)
				.refine((value) =>
					[...value].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
				),
			acknowledgeBroad: z.boolean(),
			acknowledgeManagementRisk: z.literal(true),
		})
		.strict(),
	securityMutationBase
		.extend({ command: z.literal('remove'), decisionOperation: z.uuid() })
		.strict(),
]);
export type SecurityCommand = z.infer<typeof securityCommandSchema>;

export const managedSecurityObservationSchema = z
	.object({
		volumes: z
			.array(
				z
					.object({
						role: z.enum(['security-config', 'security-data']),
						resource_id: z.uuid(),
						docker_id: z.string().min(1).max(200),
					})
					.strict(),
			)
			.max(2)
			.default([]),
		health: z
			.object({
				middleware: z.enum([
					'not_configured',
					'unavailable',
					'loaded',
					'missing_or_invalid',
				]),
				configuration: z.enum(['not_configured', 'unknown', 'matches', 'drift']),
				acquisition: z.enum([
					'not_configured',
					'unknown',
					'unavailable',
					'configured',
					'drift',
				]),
				processing: z.enum(['unknown', 'observed']),
				metrics: z
					.object({
						lines_read: z.number().int().nonnegative().safe().nullable(),
						lines_parsed: z.number().int().nonnegative().safe().nullable(),
						appsec_processed: z.number().int().nonnegative().safe().nullable(),
						appsec_blocked: z.number().int().nonnegative().safe().nullable(),
						client_ip_normalized: z.number().int().nonnegative().safe().nullable(),
					})
					.strict()
					.nullable()
					.optional(),
				appsec: z.enum([
					'disabled',
					'unknown',
					'connectivity_unverified',
					'unavailable',
					'configuration_drift',
					'listening',
					'not_listening',
				]),
				routes: z
					.array(
						z
							.object({
								website_id: z.uuid(),
								desired: z.boolean(),
								state: z.enum(['unknown', 'drift', 'attached', 'excluded']),
							})
							.strict(),
					)
					.max(1000),
			})
			.strict()
			.optional(),
		version: z.literal('1.8.1'),
		lapi: z.boolean(),
		alerts: z
			.array(
				z
					.object({
						id: z.number().int().nonnegative(),
						scenario: z.string().max(500),
						source: z.string().max(200),
						created_at: z.string().max(100),
						decisions: z
							.array(
								z
									.object({
										id: z.number().int().nonnegative(),
										value: z.string().max(200),
										scope: z.string().max(100),
										origin: z.string().max(100),
										type: z.string().max(100),
										duration: z.string().max(100),
										until: z.string().max(100).nullable().optional(),
										scenario: z.string().max(500),
										simulated: z.boolean(),
									})
									.strict(),
							)
							.max(1000),
					})
					.strict(),
			)
			.max(1000),
		decisions: z.array(securityDecisionSchema).max(1000).default([]),
		configuration: z
			.object({
				policy: securityPolicySchema,
				revision: z.number().int().positive(),
				exclusions: z.array(z.uuid()).max(1000),
				protected_sites: z.array(z.uuid()).max(1000),
				protect_all: z.boolean(),
			})
			.strict()
			.nullable()
			.default(null),
		recovery_required: z.boolean().default(false),
		manual_decisions: z
			.array(z.object({ operation_id: z.uuid(), target: z.string().max(200) }).strict())
			.max(1000),
	})
	.strict();

export const securityHardeningSchema = z
	.object({
		truncated: z.boolean(),
		containers: z
			.array(
				z
					.object({
						id: z.string().regex(/^[a-f0-9]{64}$/),
						findings: z
							.array(
								z
									.object({
										code: z.string().max(60),
										severity: z.enum(['informational', 'warning', 'critical']),
										message: z.string().max(500),
									})
									.strict(),
							)
							.max(100),
					})
					.strict(),
			)
			.max(100),
	})
	.strict();
