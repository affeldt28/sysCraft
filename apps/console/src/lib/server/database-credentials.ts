import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { seal, unseal } from './operation-security';

const purposeSchema = z.enum(['instance_admin', 'instance_monitor', 'application_user']);
export type DatabaseCredentialPurpose = z.infer<typeof purposeSchema>;
const keyIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
const keySchema = z.string().regex(/^[a-f0-9]{64}$/);
const envelopeSchema = z
	.object({ version: z.literal(1), keyId: keyIdSchema, ciphertext: z.string().min(40).max(4096) })
	.strict();
const payloadSchema = z
	.object({
		schema: z.literal('syscraft-database-credential-v1'),
		subjectId: z.uuid(),
		purpose: purposeSchema,
		password: z
			.string()
			.min(24)
			.max(128)
			.refine((value) => !/[\0\r\n]/.test(value)),
	})
	.strict();
export function configuration(env: Record<string, string | undefined>) {
	try {
		const key = keySchema.parse(env.SYSCRAFT_DATABASE_ENCRYPTION_KEY),
			id = keyIdSchema.parse(env.SYSCRAFT_DATABASE_KEY_ID ?? 'primary-v1');
		const previous = z
			.record(keyIdSchema, keySchema)
			.refine((keys) => Object.keys(keys).length <= 4)
			.parse(JSON.parse(env.SYSCRAFT_DATABASE_PREVIOUS_KEYS ?? '{}'));
		if (Object.hasOwn(previous, id))
			throw Error('Active database key must not also be a previous key');
		return { key, id, previous };
	} catch {
		throw Error('Database encryption key configuration is unavailable');
	}
}
export function generateDatabasePassword() {
	return randomBytes(32).toString('hex');
}
export function encryptDatabaseCredential(
	subjectId: string,
	purpose: DatabaseCredentialPurpose,
	password: string,
	env = process.env,
) {
	const { key, id } = configuration(env);
	const payload = payloadSchema.parse({
		schema: 'syscraft-database-credential-v1',
		subjectId,
		purpose,
		password,
	});
	return JSON.stringify({ version: 1, keyId: id, ciphertext: seal(payload, key) });
}
// Internal orchestration only. No listing/detail DTO or browser server function may call this implicitly.
export function decryptDatabaseCredential(
	envelope: string,
	subjectId: string,
	purpose: DatabaseCredentialPurpose,
	env = process.env,
) {
	const config = configuration(env);
	let value: z.infer<typeof envelopeSchema>;
	try {
		value = envelopeSchema.parse(JSON.parse(envelope));
	} catch {
		throw Error('Invalid database credential envelope');
	}
	const key =
		value.keyId === config.id
			? config.key
			: Object.hasOwn(config.previous, value.keyId)
				? config.previous[value.keyId]
				: undefined;
	if (!key) throw Error('Database credential key is unavailable');
	let payload: z.infer<typeof payloadSchema>;
	try {
		payload = payloadSchema.parse(unseal(value.ciphertext, key));
	} catch {
		throw Error('Database credential authentication failed');
	}
	if (
		payload.subjectId !== z.uuid().parse(subjectId) ||
		payload.purpose !== purposeSchema.parse(purpose)
	)
		throw Error('Database credential scope mismatch');
	return payload.password;
}
export function reencryptDatabaseCredential(
	envelope: string,
	subjectId: string,
	purpose: DatabaseCredentialPurpose,
	env = process.env,
) {
	return encryptDatabaseCredential(
		subjectId,
		purpose,
		decryptDatabaseCredential(envelope, subjectId, purpose, env),
		env,
	);
}
