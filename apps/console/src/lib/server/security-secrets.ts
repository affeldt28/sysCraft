import '@tanstack/react-start/server-only';
import { z } from 'zod';
import { decryptSecretEnvelope, encryptSecretEnvelope } from './secret-envelope';

const secret = z
	.string()
	.min(1)
	.max(512)
	.refine((v) => !/[\0\n\r]/.test(v));
const payloadSchema = z
	.object({
		schema: z.literal('syscraft-security-secret-v1'),
		subjectId: z.uuid(),
		purpose: z.enum(['decision_reader', 'watcher', 'traefik_bouncer']),
		credential: secret,
		login: z.string().min(1).max(100).optional(),
	})
	.strict()
	.superRefine((v, ctx) => {
		if ((v.purpose === 'watcher') !== (v.login !== undefined))
			ctx.addIssue({
				code: 'custom',
				message: 'Login is required only for watcher credentials',
			});
	});
type Payload = z.infer<typeof payloadSchema>;
const SECURITY_SECRET_MESSAGES = {
	invalidEnvelope: 'Security credential authentication failed',
	unavailableKey: 'Security credential authentication failed',
	authFailed: 'Security credential authentication failed',
	scopeMismatch: 'Security credential authentication failed',
};
export function encryptSecuritySecret(payload: Omit<Payload, 'schema'>, env = process.env) {
	return encryptSecretEnvelope(
		{ ...payload, schema: 'syscraft-security-secret-v1' },
		payloadSchema,
		env,
	);
}
export function decryptSecuritySecret(
	envelope: string,
	subjectId: string,
	purpose: Payload['purpose'],
	env = process.env,
): Payload {
	return decryptSecretEnvelope(
		envelope,
		payloadSchema,
		{ subjectId, purpose, messages: SECURITY_SECRET_MESSAGES },
		env,
	);
}
