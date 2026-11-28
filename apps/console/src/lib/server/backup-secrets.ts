import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { configuration } from './database-credentials';
import { seal, unseal } from './operation-security';

const secret = z
	.string()
	.min(1)
	.max(512)
	.refine((v) => !/[\0\n\r]/.test(v));
const payloadSchema = z.discriminatedUnion('purpose', [
	z
		.object({
			schema: z.literal('syscraft-backup-secret-v1'),
			subjectId: z.uuid(),
			purpose: z.literal('repository'),
			password: secret.min(32),
		})
		.strict(),
	z
		.object({
			schema: z.literal('syscraft-backup-secret-v1'),
			subjectId: z.uuid(),
			purpose: z.literal('storage'),
			accessKey: secret,
			secretKey: secret,
		})
		.strict(),
]);
type Payload = z.infer<typeof payloadSchema>;
const envelopeSchema = z
	.object({ version: z.literal(1), keyId: z.string(), ciphertext: z.string().max(10000) })
	.strict();
export const generateRepositoryPassword = () => randomBytes(32).toString('hex');
export function encryptBackupSecret(
	payload:
		| Omit<Extract<Payload, { purpose: 'repository' }>, 'schema'>
		| Omit<Extract<Payload, { purpose: 'storage' }>, 'schema'>,
	env = process.env,
) {
	const { id, key } = configuration(env);
	return JSON.stringify({
		version: 1,
		keyId: id,
		ciphertext: seal(
			payloadSchema.parse({ ...payload, schema: 'syscraft-backup-secret-v1' }),
			key,
		),
	});
}
export function decryptBackupSecret(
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
		throw Error('Backup credential authentication failed');
	}
}
