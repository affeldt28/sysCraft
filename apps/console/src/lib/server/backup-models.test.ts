import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { expect, it } from 'vitest';
import {
	backupDestinations,
	backupRepositories,
	backupSecrets,
	dockerResources,
	servers,
} from './db/schema';

it('adds backup metadata without changing existing resources and enforces repository server boundaries', async () => {
	const pg = new PGlite();
	try {
		const folder = new URL('../../../drizzle/', import.meta.url);
		const journal = JSON.parse(
			await readFile(new URL('meta/_journal.json', folder), 'utf8'),
		) as { entries: { tag: string }[] };
		for (const entry of journal.entries)
			await pg.exec(await readFile(new URL(`${entry.tag}.sql`, folder), 'utf8'));
		const db = drizzle(pg);
		for (const id of ['one', 'two'])
			await db.insert(servers).values({ id, name: id, hostname: id, endpointRef: id });
		await db.insert(dockerResources).values({
			id: 'repo',
			serverId: 'one',
			serverIdentity: 'agent',
			projectId: 'repo',
			kind: 'backup_repository',
			name: 'Recovery',
		});
		await db.insert(backupSecrets).values({
			id: 'secret',
			subjectId: 'repo',
			purpose: 'repository',
			envelope: 'encrypted-only',
		});
		await db.insert(backupDestinations).values({
			id: 'destination',
			serverId: 'two',
			name: 'Different server',
			configuration: { type: 'local' },
		});
		await expect(
			db.insert(backupRepositories).values({
				id: 'repo',
				serverId: 'one',
				destinationId: 'destination',
				name: 'Recovery',
				credentialId: 'secret',
			}),
		).rejects.toThrow();
		expect(await db.select().from(servers)).toHaveLength(2);
		expect(await db.select().from(dockerResources)).toHaveLength(1);
	} finally {
		await pg.close();
	}
}, 20000);
