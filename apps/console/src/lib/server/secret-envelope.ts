import '@tanstack/react-start/server-only';
import { z } from 'zod';
import { parseDatabaseKeyRing } from '../../../../../tooling/database-keys';
import { seal, unseal } from './operation-security';

const keyIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
const keySchema = z.string().regex(/^[a-f0-9]{64}$/);
const envelopeSchema = z
	.object({
		version: z.literal(1),
		keyId: keyIdSchema,
		ciphertext: z.string().min(40).max(10000),
	})
	.strict();

export function configuration(env: Record<string, string | undefined>) {
	try {
		const key = keySchema.parse(env.SYSCRAFT_DATABASE_ENCRYPTION_KEY);
		const { id, previous } = parseDatabaseKeyRing(env);
		return { key, id, previous };
	} catch {
		throw Error('Database encryption key configuration is unavailable');
	}
}

export function encryptSecretEnvelope<T extends Record<string, unknown>>(
	payload: T,
	schema: z.ZodType<T>,
	env: Record<string, string | undefined> = process.env,
): string {
	const { id, key } = configuration(env);
	return JSON.stringify({
		version: 1,
		keyId: id,
		ciphertext: seal(schema.parse(payload), key),
	});
}

export interface SecretEnvelopeErrorMessages {
	invalidEnvelope: string;
	unavailableKey: string;
	authFailed: string;
	scopeMismatch: string;
}

export function decryptSecretEnvelope<T extends { subjectId: string; purpose: string }>(
	envelope: string,
	schema: z.ZodType<T>,
	options: {
		subjectId: string;
		purpose: string;
		messages: SecretEnvelopeErrorMessages;
	},
	env: Record<string, string | undefined> = process.env,
): T {
	const config = configuration(env);
	let value: z.infer<typeof envelopeSchema>;
	try {
		value = envelopeSchema.parse(JSON.parse(envelope));
	} catch {
		throw Error(options.messages.invalidEnvelope);
	}
	const key =
		value.keyId === config.id
			? config.key
			: Object.hasOwn(config.previous, value.keyId)
				? config.previous[value.keyId]
				: undefined;
	if (!key) throw Error(options.messages.unavailableKey);
	let payload: T;
	try {
		payload = schema.parse(unseal(value.ciphertext, key));
	} catch {
		throw Error(options.messages.authFailed);
	}
	if (payload.subjectId !== options.subjectId || payload.purpose !== options.purpose) {
		throw Error(options.messages.scopeMismatch);
	}
	return payload;
}
