import '@tanstack/react-start/server-only';
import { z } from 'zod';
import { configuration } from './database-credentials';
import { seal, unseal } from './operation-security';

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
const envelopeSchema = z
	.object({ version: z.literal(1), keyId: z.string(), ciphertext: z.string().max(10000) })
	.strict();
export function encryptSecuritySecret(payload: Omit<Payload, 'schema'>, env = process.env) {
	const { id, key } = configuration(env);
	return JSON.stringify({
		version: 1,
		keyId: id,
		ciphertext: seal(
			payloadSchema.parse({ ...payload, schema: 'syscraft-security-secret-v1' }),
			key,
		),
	});
}
export function decryptSecuritySecret(
	envelope: string,
	subjectId: string,
	purpose: Payload['purpose'],
	env = process.env,
): Payload {
	try {
		const config = configuration(env),
			value = envelopeSchema.parse(JSON.parse(envelope));
		const key =
			value.keyId === config.id
				? config.key
				: Object.hasOwn(config.previous, value.keyId)
					? config.previous[value.keyId]
					: undefined;
		if (!key) throw Error();
		const payload = payloadSchema.parse(unseal(value.ciphertext, key));
		if (payload.subjectId !== subjectId || payload.purpose !== purpose) throw Error();
		return payload;
	} catch {
		throw Error('Security credential authentication failed');
	}
}
