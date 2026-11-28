import { containerConfigSchema, operationInputSchema } from '@syscraft/api-contract';
import { expect, it } from 'vitest';
import { capability, fingerprint, seal, unseal } from './operation-security';

it('encrypts queued secrets, authenticates ciphertext and binds idempotency to payload', () => {
	const secret = 'a'.repeat(64),
		encrypted = seal({ environment: { PASSWORD: 'private-value' } }, secret);
	expect(encrypted).not.toContain('private-value');
	expect(unseal(encrypted, secret)).toEqual({ environment: { PASSWORD: 'private-value' } });
	expect(() => unseal(encrypted, 'b'.repeat(64))).toThrow();
	expect(fingerprint({ a: 1 }, secret)).not.toEqual(fingerprint({ a: 2 }, secret));
	expect(capability(secret, 'host', '{}', '1').signature).not.toEqual(
		capability(secret, 'other', '{}', '1').signature,
	);
});
it('rejects raw Engine options, unsafe mounts and duplicate published ports', () => {
	const config = {
		name: 'app',
		image: 'nginx:alpine',
		limits: { nano_cpus: 1e9, memory_bytes: 128 * 1024 * 1024 },
	};
	expect(containerConfigSchema.safeParse(config).success).toBe(true);
	expect(containerConfigSchema.safeParse({ ...config, privileged: true }).success).toBe(false);
	expect(
		containerConfigSchema.safeParse({
			...config,
			mounts: [
				{
					resource_id: crypto.randomUUID(),
					destination: '/var/run/docker.sock',
					read_only: false,
				},
			],
		}).success,
	).toBe(false);
	expect(
		containerConfigSchema.safeParse({
			...config,
			ports: [
				{ host: 8080, container: 80, protocol: 'tcp' },
				{ host: 8080, container: 90, protocol: 'tcp' },
			],
		}).success,
	).toBe(false);
	expect(
		operationInputSchema.safeParse({
			serverId: crypto.randomUUID(),
			idempotencyKey: crypto.randomUUID(),
			request: { action: 'exec', command: 'sh' },
		}).success,
	).toBe(false);
});
