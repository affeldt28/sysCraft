import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { servers, user } from './db/schema';
import { ControlError } from './errors';
import { register } from './infrastructure';

it('maps duplicate server endpoint registrations to conflict rather than internal_error', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-infra-test-')),
		previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);
	try {
		await initializeDatabase();
		await database().db.delete(servers);
		await database().db.insert(user).values({
			id: 'infra-admin',
			name: 'Admin',
			email: 'admin@infra.test',
			role: 'admin',
		});

		const created = await register(
			{ name: 'Primary Host', hostname: 'primary.local', endpointRef: 'local' },
			'infra-admin',
		);
		expect(created.id).toBeTruthy();

		let caught: unknown;
		try {
			await register(
				{ name: 'Duplicate Host', hostname: 'dup.local', endpointRef: 'local' },
				'infra-admin',
			);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(ControlError);
		expect((caught as ControlError).code).toBe('conflict');
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
