import '@tanstack/react-start/server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ControlError } from './errors';
import { seal, unseal } from './operation-security';

const environmentSecretPayloadSchema = z
	.object({
		schema: z.literal('syscraft-env-secret-v1'),
		value: z.string(),
	})
	.strict();

export function encryptEnvironmentSecret(value: string) {
	const validated = environmentSecretPayloadSchema.parse({
		schema: 'syscraft-env-secret-v1',
		value,
	});
	const fingerprint = createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 24);
	return {
		fingerprint,
		envelope: seal(validated),
	};
}

export function decryptEnvironmentSecret(envelope: string): string {
	const parsed = environmentSecretPayloadSchema.safeParse(unseal(envelope));
	if (!parsed.success) throw new ControlError('internal_error');
	return parsed.data.value;
}
