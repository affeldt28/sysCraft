import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { decryptSecretEnvelope, encryptSecretEnvelope } from './secret-envelope';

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
const BACKUP_SECRET_MESSAGES = {
	invalidEnvelope: 'Backup credential authentication failed',
	unavailableKey: 'Backup credential authentication failed',
	authFailed: 'Backup credential authentication failed',
	scopeMismatch: 'Backup credential authentication failed',
};
export const generateRepositoryPassword = () => randomBytes(32).toString('hex');
export function encryptBackupSecret(
	payload:
		| Omit<Extract<Payload, { purpose: 'repository' }>, 'schema'>
		| Omit<Extract<Payload, { purpose: 'storage' }>, 'schema'>,
	env = process.env,
) {
	return encryptSecretEnvelope(
		{ ...payload, schema: 'syscraft-backup-secret-v1' } as Payload,
		payloadSchema,
		env,
	);
}
export function decryptBackupSecret(
	envelope: string,
	subjectId: string,
	purpose: Payload['purpose'],
	env = process.env,
): Payload {
	return decryptSecretEnvelope(
		envelope,
		payloadSchema,
		{ subjectId, purpose, messages: BACKUP_SECRET_MESSAGES },
		env,
	);
}
