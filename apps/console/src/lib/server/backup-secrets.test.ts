import { expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import {
	decryptBackupSecret,
	encryptBackupSecret,
	generateRepositoryPassword,
} from './backup-secrets';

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
});
