import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { expect, it } from 'vitest';
import { servers, settings, snapshots } from './schema';

it('initializes the full schema and preserves configuration on repeated setup', async () => {
	const pg = new PGlite();
	try {
		const db = drizzle(pg);
		await migrate(db, { migrationsFolder: 'drizzle' });
		await db
			.insert(servers)
			.values({ id: 'server-1', name: 'Test host', hostname: 'test', endpointRef: 'local' });
		await db.insert(settings).values({ key: 'general', value: { appName: 'SysCraft' } });
		await migrate(db, { migrationsFolder: 'drizzle' });
		expect(
			(await pg.query('SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations'))
				.rows,
		).toEqual([{ count: 1 }]);
		expect((await db.select().from(servers))[0]?.endpointRef).toBe('local');
		expect((await db.select().from(settings))[0]?.value).toEqual({ appName: 'SysCraft' });
		await expect(
			db.insert(snapshots).values({ id: 'bad', serverId: 'missing', timestamp: new Date() }),
		).rejects.toThrow();
	} finally {
		await pg.close();
	}
}, 15000);
