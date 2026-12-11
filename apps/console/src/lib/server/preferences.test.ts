import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { user } from './db/schema';
import { preferences, saveSettings } from './infrastructure';

it('persists, normalizes, and clears the configurable default website domain preference', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-prefs-test-')),
		previous = { ...process.env };
	process.env.SYSCRAFT_DEV_MANAGED = '1';
	process.env.SYSCRAFT_DEV_DATABASE = directory;
	process.env.BETTER_AUTH_SECRET = 'b'.repeat(64);
	process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY = 'c'.repeat(64);
	try {
		await initializeDatabase();
		await database().db.insert(user).values({
			id: 'prefs-admin',
			name: 'Admin',
			email: 'admin@prefs.test',
			role: 'admin',
		});

		expect(await preferences()).toMatchObject({
			appName: 'SysCraft',
			defaultDomain: '',
		});

		const saved = await saveSettings(
			{ appName: 'Agency Panel', defaultDomain: 'MyDomain.COM' },
			'prefs-admin',
		);
		expect(saved).toEqual({
			appName: 'Agency Panel',
			defaultDomain: 'mydomain.com',
			defaultPhpVersion: '8.4',
		});
		expect(await preferences()).toMatchObject({
			appName: 'Agency Panel',
			defaultDomain: 'mydomain.com',
		});

		await expect(
			saveSettings(
				{ appName: 'Agency Panel', defaultDomain: 'https://bad.test/' },
				'prefs-admin',
			),
		).rejects.toThrow();

		await saveSettings({ defaultPhpVersion: '8.3' }, 'prefs-admin');
		expect(await preferences()).toMatchObject({
			appName: 'Agency Panel',
			defaultDomain: 'mydomain.com',
			defaultPhpVersion: '8.3',
		});
		await saveSettings({ appName: 'Agency Panel', defaultDomain: '' }, 'prefs-admin');
		expect(await preferences()).toMatchObject({
			appName: 'Agency Panel',
			defaultDomain: '',
		});
	} finally {
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
