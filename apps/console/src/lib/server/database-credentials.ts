import '@tanstack/react-start/server-only';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { configuration, decryptSecretEnvelope, encryptSecretEnvelope } from './secret-envelope';

const purposeSchema = z.enum(['instance_admin', 'instance_monitor', 'application_user']);
export type DatabaseCredentialPurpose = z.infer<typeof purposeSchema>;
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

export { configuration };

export function generateDatabasePassword() {
	return randomBytes(32).toString('hex');
}
export function encryptDatabaseCredential(
	subjectId: string,
	purpose: DatabaseCredentialPurpose,
	password: string,
	env = process.env,
) {
	return encryptSecretEnvelope(
		{
			schema: 'syscraft-database-credential-v1',
			subjectId,
			purpose,
			password,
		},
		payloadSchema,
		env,
	);
}
// Internal orchestration only. No listing/detail DTO or browser server function may call this implicitly.
export function decryptDatabaseCredential(
	envelope: string,
	subjectId: string,
	purpose: DatabaseCredentialPurpose,
	env = process.env,
) {
	const parsedSubject = z.uuid().parse(subjectId);
	const parsedPurpose = purposeSchema.parse(purpose);
	const payload = decryptSecretEnvelope(
		envelope,
		payloadSchema,
		{
			subjectId: parsedSubject,
			purpose: parsedPurpose,
			messages: {
				invalidEnvelope: 'Invalid database credential envelope',
				unavailableKey: 'Database credential key is unavailable',
				authFailed: 'Database credential authentication failed',
				scopeMismatch: 'Database credential scope mismatch',
			},
		},
		env,
	);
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
