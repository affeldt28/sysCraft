import { expect, it } from 'vitest';
import { databaseKeyConfiguration } from '../../../../../tooling/database-keys';
import {
	decryptDatabaseCredential,
	encryptDatabaseCredential,
	generateDatabasePassword,
	reencryptDatabaseCredential,
} from './database-credentials';

const env = { SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'a'.repeat(64), SYSCRAFT_DATABASE_KEY_ID: 'first' };
it('authenticates secret values, resource identity and purpose under a dedicated key', () => {
	const subject = crypto.randomUUID(),
		password = generateDatabasePassword();
	expect(password).toMatch(/^[a-f0-9]{64}$/);
	expect(generateDatabasePassword()).not.toBe(password);
	const envelope = encryptDatabaseCredential(subject, 'application_user', password, env);
	expect(envelope).not.toContain(password);
	expect(decryptDatabaseCredential(envelope, subject, 'application_user', env)).toBe(password);
	expect(() =>
		decryptDatabaseCredential(envelope, crypto.randomUUID(), 'application_user', env),
	).toThrow('scope mismatch');
	expect(() => decryptDatabaseCredential(envelope, subject, 'instance_admin', env)).toThrow(
		'scope mismatch',
	);
	const value = JSON.parse(envelope);
	value.ciphertext = value.ciphertext.slice(0, -3) + 'AAA';
	expect(() =>
		decryptDatabaseCredential(JSON.stringify(value), subject, 'application_user', env),
	).toThrow('authentication failed');
	expect(() =>
		encryptDatabaseCredential(subject, 'application_user', password, {
			BETTER_AUTH_SECRET: 'b'.repeat(64),
		}),
	).toThrow('configuration is unavailable');
});
it('rotates the encryption key without rotating application passwords and fails when a required old key is absent', () => {
	const subject = crypto.randomUUID(),
		password = generateDatabasePassword(),
		old = encryptDatabaseCredential(subject, 'instance_admin', password, env);
	const next = {
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'b'.repeat(64),
		SYSCRAFT_DATABASE_KEY_ID: 'second',
		SYSCRAFT_DATABASE_PREVIOUS_KEYS: JSON.stringify({
			first: env.SYSCRAFT_DATABASE_ENCRYPTION_KEY,
		}),
	};
	const updated = reencryptDatabaseCredential(old, subject, 'instance_admin', next);
	expect(JSON.parse(updated).keyId).toBe('second');
	expect(
		decryptDatabaseCredential(updated, subject, 'instance_admin', {
			...next,
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: '{}',
		}),
	).toBe(password);
	expect(() =>
		decryptDatabaseCredential(old, subject, 'instance_admin', {
			...next,
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: '{}',
		}),
	).toThrow('key is unavailable');
});

it('preserves operator key labels and rejects malformed keyrings without echoing keys', () => {
	const previous = JSON.stringify({ old: 'a'.repeat(64) });
	expect(
		databaseKeyConfiguration({
			SYSCRAFT_DATABASE_KEY_ID: 'current',
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: previous,
		}),
	).toEqual({ SYSCRAFT_DATABASE_KEY_ID: 'current', SYSCRAFT_DATABASE_PREVIOUS_KEYS: previous });
	expect(() =>
		databaseKeyConfiguration({
			SYSCRAFT_DATABASE_KEY_ID: 'old',
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: previous,
		}),
	).toThrow('Invalid database encryption key configuration');
	expect(() =>
		databaseKeyConfiguration({ SYSCRAFT_DATABASE_PREVIOUS_KEYS: 'private-invalid-key-value' }),
	).toThrow('Invalid database encryption key configuration');
});
