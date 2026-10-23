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
