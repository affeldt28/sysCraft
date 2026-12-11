import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { environmentUpsertSchema, environmentVariableUpsertSchema } from '@syscraft/api-contract';
import { describe, expect, it } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { websiteEnvironments, websiteEnvironmentVariables } from './db/schema';
import { decryptEnvironmentSecret, encryptEnvironmentSecret } from './environment-secrets';

describe('application environment models and encrypted secrets', () => {
	it('seals secret values and validates environment contracts', () => {
		const previous = process.env.BETTER_AUTH_SECRET;
		process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
		try {
			const secretValue = 'super-secret-database-password-999';
			const sealed = encryptEnvironmentSecret(secretValue);
			expect(sealed.envelope).not.toContain(secretValue);
			expect(sealed.fingerprint).toHaveLength(24);
			expect(decryptEnvironmentSecret(sealed.envelope)).toBe(secretValue);

			const env = environmentUpsertSchema.parse({
				websiteId: crypto.randomUUID(),
				name: 'staging',
				domains: ['staging.example.com'],
				cpuCores: 2,
				memoryMib: 1024,
				accessMode: 'ip_allowlist',
				allowedCidrs: ['198.51.100.0/24'],
			});
			expect(env.name).toBe('staging');

			const variable = environmentVariableUpsertSchema.parse({
				environmentId: crypto.randomUUID(),
				key: 'API_TOKEN',
				value: secretValue,
				isSecret: true,
			});
			expect(variable.isSecret).toBe(true);

			expect(() =>
				environmentVariableUpsertSchema.parse({
					environmentId: crypto.randomUUID(),
					key: 'bad-lowercase-key',
					value: 'x',
				}),
			).toThrow();
		} finally {
			process.env.BETTER_AUTH_SECRET = previous;
		}
	});

	it('initializes website_environments and website_environment_variables tables', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'syscraft-env-schema-'));
		const previous = { ...process.env };
		process.env.SYSCRAFT_DEV_MANAGED = '1';
		process.env.SYSCRAFT_DEV_DATABASE = directory;
		process.env.BETTER_AUTH_SECRET = 'a'.repeat(64);
		process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'b'.repeat(64);

		try {
			await initializeDatabase();
			expect(await database().db.select().from(websiteEnvironments)).toEqual([]);
			expect(await database().db.select().from(websiteEnvironmentVariables)).toEqual([]);
		} finally {
			await closeDatabase().catch(() => undefined);
			process.env = previous;
			await rm(directory, { recursive: true, force: true });
		}
	});
});
