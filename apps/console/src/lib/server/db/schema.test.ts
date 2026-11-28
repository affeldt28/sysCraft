import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { expect, it } from 'vitest';
import { servers, settings, snapshots } from './schema';

it('applies the PostgreSQL migration and persists configuration with referential integrity', async () => {
	const pg = new PGlite();
	try {
		await pg.exec(
			await readFile(
				new URL('../../../../drizzle/0000_odd_moon_knight.sql', import.meta.url),
				'utf8',
			),
		);
		await pg.exec(
			await readFile(
				new URL('../../../../drizzle/0001_reflective_dazzler.sql', import.meta.url),
				'utf8',
			),
		);
		const db = drizzle(pg);
		await db
			.insert(servers)
			.values({ id: 'server-1', name: 'Test host', hostname: 'test', endpointRef: 'local' });
		await db.insert(settings).values({ key: 'general', value: { appName: 'SysCraft' } });
		expect((await db.select().from(servers))[0]?.endpointRef).toBe('local');
		expect((await db.select().from(settings))[0]?.value).toEqual({ appName: 'SysCraft' });
		await expect(
			db.insert(snapshots).values({ id: 'bad', serverId: 'missing', timestamp: new Date() }),
		).rejects.toThrow();
	} finally {
		await pg.close();
	}
}, 15000);
