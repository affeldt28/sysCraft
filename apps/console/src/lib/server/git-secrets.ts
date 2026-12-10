import '@tanstack/react-start/server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ControlError } from './errors';
import { seal, unseal } from './operation-security';

const gitSecretPayloadSchema = z.discriminatedUnion('authType', [
	z
		.object({
			schema: z.literal('syscraft-git-secret-v1'),
			authType: z.literal('https_token'),
			username: z.string().nullable(),
			token: z.string().min(4),
		})
		.strict(),
	z
		.object({
			schema: z.literal('syscraft-git-secret-v1'),
			authType: z.literal('ssh_key'),
			sshPrivateKey: z.string().min(32),
			sshKnownHosts: z.string().nullable(),
		})
		.strict(),
]);

export type DecryptedGitSecret = z.infer<typeof gitSecretPayloadSchema>;

export function encryptGitCredential(
	input:
		| { authType: 'https_token'; username: string | null; token: string }
		| { authType: 'ssh_key'; sshPrivateKey: string; sshKnownHosts: string | null },
) {
	const validated = gitSecretPayloadSchema.parse({
		schema: 'syscraft-git-secret-v1',
		...input,
	});
	const material =
		validated.authType === 'https_token' ? validated.token : validated.sshPrivateKey;
	const fingerprint = createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 24);
	return {
		fingerprint,
		envelope: seal(validated),
	};
}

export function decryptGitCredential(envelope: string): DecryptedGitSecret {
	const parsed = gitSecretPayloadSchema.safeParse(unseal(envelope));
	if (!parsed.success) throw new ControlError('internal_error');
	return parsed.data;
}

const MAX_LOG_BYTES = 65536;

export function scrubSecretsFromLog(raw: string, secrets: string[]): string {
	let output = raw;
	for (const secret of secrets) {
		if (!secret || secret.length < 4) continue;
		output = output.split(secret).join('[REDACTED]');
		const b64 = Buffer.from(secret, 'utf8').toString('base64');
		if (b64.length >= 8) {
			output = output.split(b64).join('[REDACTED]');
		}
		const encoded = encodeURIComponent(secret);
		if (encoded !== secret && encoded.length >= 6) {
			output = output.split(encoded).join('[REDACTED]');
		}
	}
	output = output.replace(/(https:\/\/)([^/@:\s]+):([^/@\s]+)@/gi, '$1[REDACTED]:[REDACTED]@');
	output = output.replace(
		/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
		'[REDACTED PRIVATE KEY]',
	);
	if (Buffer.byteLength(output, 'utf8') <= MAX_LOG_BYTES) return output;
	return Buffer.from(output, 'utf8').subarray(0, MAX_LOG_BYTES).toString('utf8');
}
