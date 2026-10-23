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
	})
	.strict();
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
	securityMutationBase.extend({ command: z.literal('install') }).strict(),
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
		manual_decisions: z
			.array(z.object({ operation_id: z.uuid(), target: z.string().max(200) }).strict())
			.max(1000),
	})
	.strict();
