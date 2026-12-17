import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import {
	decryptBackupSecret,
	encryptBackupSecret,
	generateRepositoryPassword,
} from './backup-secrets';
import { decryptSecuritySecret, encryptSecuritySecret } from './security-secrets';

it('authenticates backup secret subject and purpose without exposing credentials in envelopes', () => {
	const env = { SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'b'.repeat(64) } as NodeJS.ProcessEnv;
	const subjectId = crypto.randomUUID(),
		password = generateRepositoryPassword();
	const envelope = encryptBackupSecret({ subjectId, purpose: 'repository', password }, env);
	expect(envelope).not.toContain(password);
	expect(decryptBackupSecret(envelope, subjectId, 'repository', env)).toMatchObject({ password });
	expect(() => decryptBackupSecret(envelope, crypto.randomUUID(), 'repository', env)).toThrow(
		'authentication failed',
	);
	expect(() => decryptBackupSecret(envelope, subjectId, 'storage', env)).toThrow(
		'authentication failed',
	);
	expect(() =>
		decryptBackupSecret(envelope, subjectId, 'repository', {
			SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'a'.repeat(64),
		}),
	).toThrow('authentication failed');

	const rotatedEnv = {
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'c'.repeat(64),
		SYSCRAFT_DATABASE_KEY_ID: 'v2',
		SYSCRAFT_DATABASE_PREVIOUS_KEYS: JSON.stringify({ 'primary-v1': 'b'.repeat(64) }),
	};
	expect(decryptBackupSecret(envelope, subjectId, 'repository', rotatedEnv)).toMatchObject({
		password,
	});
});

it('seals and decrypts security secrets via the shared secret envelope with key rotation', () => {
	const env = {
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'b'.repeat(64),
		SYSCRAFT_DATABASE_KEY_ID: 'sec-v1',
	};
	const subjectId = crypto.randomUUID();
	const envelope = encryptSecuritySecret(
		{
			subjectId,
			purpose: 'watcher',
			login: 'syscraft-node',
			credential: 'watcher-secret-value',
		},
		env,
	);
	expect(envelope).not.toContain('watcher-secret-value');
	expect(
		decryptSecuritySecret(envelope, subjectId, 'watcher', {
			SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'd'.repeat(64),
			SYSCRAFT_DATABASE_KEY_ID: 'sec-v2',
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: JSON.stringify({ 'sec-v1': 'b'.repeat(64) }),
		}),
	).toMatchObject({ login: 'syscraft-node', credential: 'watcher-secret-value' });
	expect(() => decryptSecuritySecret(envelope, subjectId, 'traefik_bouncer', env)).toThrow(
		'Security credential authentication failed',
	);
});
