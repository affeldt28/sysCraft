import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { phpVersionSchema } from '@syscraft/api-contract';
import { expect, it, vi } from 'vitest';
import { closeDatabase, database, initializeDatabase } from './db';
import { user } from './db/schema';
import { listNotifications } from './notifications';
import {
	assertPhpVersionRegistered,
	checkPhpReleases,
	getPhpReleaseStatus,
	listPhpVersions,
	registerPhpVersion,
	unregisterPhpVersion,
} from './php-versions';

it('checks official images, registers future branches and notifies once about upstream releases', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-php-versions-'));
	const previous = { ...process.env };
	Object.assign(process.env, {
		SYSCRAFT_DEV_MANAGED: '1',
		SYSCRAFT_DEV_DATABASE: directory,
		BETTER_AUTH_SECRET: 'b'.repeat(64),
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: 'c'.repeat(64),
	});
	const fetch = vi.fn<typeof globalThis.fetch>();
	vi.stubGlobal('fetch', fetch);
	try {
		await initializeDatabase();
		await database().db.insert(user).values({
			id: 'php-admin',
			name: 'Admin',
			email: 'admin@php.test',
			role: 'admin',
		});
		expect(phpVersionSchema.safeParse('docker.io/other:9.0').success).toBe(false);
		expect(await listPhpVersions()).toEqual(['8.3', '8.4']);
		await expect(assertPhpVersionRegistered('9.0')).rejects.toMatchObject({
			code: 'validation_error',
		});

		fetch
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockResolvedValueOnce(new Response(null, { status: 404 }));
		expect((await registerPhpVersion('9.0', 'php-admin')).status).toBe('missing_images');
		expect(await listPhpVersions()).toEqual(['8.3', '8.4']);

		const baseline = new Date('2026-01-01T00:00:00Z');
		const patch = { branch: '8.4', latest: '8.4.10', state: 'stable' };
		fetch.mockResolvedValueOnce(
			Response.json([patch, { branch: '8.3', latest: '8.3.40', state: 'security' }]),
		);
		await checkPhpReleases(baseline);
		expect(await listNotifications()).toHaveLength(0);

		const newer = new Date('2026-01-02T00:00:01Z');
		fetch.mockImplementation(async () =>
			Response.json([
				{ ...patch, latest: '8.4.11' },
				{ branch: '8.3', latest: '8.3.40', state: 'eol' },
				{ branch: '8.5', latest: '8.5.0', state: 'stable' },
				{ branch: '9.0', latest: '9.0.0', state: 'stable' },
				{ branch: '10.0', latest: '10.0.0beta1', state: 'beta' },
			]),
		);
		await Promise.all([checkPhpReleases(newer), checkPhpReleases(newer)]);
		expect(await getPhpReleaseStatus()).toMatchObject({
			checkedAt: newer.toISOString(),
			releases: [
				{ branch: '8.3', latest: '8.3.40', state: 'eol' },
				{ branch: '8.4', latest: '8.4.11', state: 'stable' },
				{ branch: '8.5', latest: '8.5.0', state: 'stable' },
				{ branch: '9.0', latest: '9.0.0', state: 'stable' },
			],
		});
		expect((await listNotifications()).map(({ title }) => title).sort()).toEqual([
			'New PHP major version available: 9.0.0',
			'New PHP version available: 8.5.0',
			'PHP 8.4.11 released',
		]);
		expect(await listPhpVersions()).toEqual(['8.3', '8.4']);

		fetch.mockClear().mockImplementation(async () => new Response(null, { status: 200 }));
		expect((await registerPhpVersion('9.0', 'php-admin')).status).toBe('registered');
		expect(fetch.mock.calls.map(([url]) => url)).toEqual([
			'https://hub.docker.com/v2/namespaces/library/repositories/wordpress/tags/php9.0-apache',
			'https://hub.docker.com/v2/namespaces/library/repositories/wordpress/tags/cli-php9.0',
		]);
		expect(await listPhpVersions()).toEqual(['8.3', '8.4', '9.0']);
		await expect(assertPhpVersionRegistered('9.0')).resolves.toBeUndefined();
		expect(await unregisterPhpVersion('8.4', 'php-admin')).toEqual({
			status: 'global_default',
		});
		expect(await unregisterPhpVersion('8.3', 'php-admin')).toEqual({ status: 'unregistered' });
		expect(await unregisterPhpVersion('8.3', 'php-admin')).toEqual({ status: 'unregistered' });
		expect(await unregisterPhpVersion('9.0', 'php-admin')).toEqual({ status: 'unregistered' });
		expect(await listPhpVersions()).toEqual(['8.4']);
		await expect(assertPhpVersionRegistered('8.3')).rejects.toMatchObject({
			code: 'validation_error',
		});
		expect((await registerPhpVersion('8.3', 'php-admin')).status).toBe('registered');
		expect(await listPhpVersions()).toEqual(['8.3', '8.4']);
	} finally {
		vi.unstubAllGlobals();
		await closeDatabase();
		process.env = previous;
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
