import '@tanstack/react-start/server-only';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as postgresDrizzle } from 'drizzle-orm/node-postgres';
import { drizzle as pgliteDrizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';
import * as schema from './schema';

export function createDatabase(connectionString: string) {
	const pool = new Pool({
		connectionString,
		max: 8,
		connectionTimeoutMillis: 5000,
		statement_timeout: 10000,
	});
	return { kind: 'postgres' as const, db: postgresDrizzle(pool, { schema }), pool };
}
function createDevelopmentDatabase(path: string) {
	const client = new PGlite(path);
	const db = pgliteDrizzle(client, { schema });
	return { kind: 'pglite' as const, db, client, ready: undefined as Promise<void> | undefined };
}
type Database = ReturnType<typeof createDatabase> | ReturnType<typeof createDevelopmentDatabase>;
// Vite reloads server modules. Keep one PGlite instance/connection per process and data directory.
const state = globalThis as typeof globalThis & {
	__ferrixDatabase?: { key: string; value: Database };
};
export function managedDevelopment(env: Record<string, string | undefined> = process.env) {
	return (
		env.NODE_ENV !== 'production' &&
		env.FERRIX_DEV_MANAGED === '1' &&
		Boolean(env.FERRIX_DEV_DATABASE)
	);
}
export function database() {
	if (process.env.NODE_ENV === 'production' && process.env.FERRIX_DEV_MANAGED === '1')
		throw new Error('Managed PGlite development cannot run in production');
	const dev = managedDevelopment();
	const key = dev
		? `pglite:${process.env.FERRIX_DEV_DATABASE}`
		: `postgres:${process.env.DATABASE_URL}`;
	if (state.__ferrixDatabase?.key === key) return state.__ferrixDatabase.value;
	if (state.__ferrixDatabase)
		throw new Error('Restart the server after changing database configuration');
	if (!dev && !process.env.DATABASE_URL) throw new Error('DATABASE_URL is required in live mode');
	const value = dev
		? createDevelopmentDatabase(process.env.FERRIX_DEV_DATABASE!)
		: createDatabase(process.env.DATABASE_URL!);
	state.__ferrixDatabase = { key, value };
	return value;
}
export async function initializeDatabase() {
	const value = database();
	if (value.kind !== 'pglite') return;
	value.ready ??= (async () => {
		await migrate(value.db, { migrationsFolder: resolve(process.cwd(), 'drizzle') });
		await value.db
			.insert(schema.servers)
			.values({
				id: crypto.randomUUID(),
				name: 'Local development',
				hostname: 'localhost',
				endpointRef: 'local',
			})
			.onConflictDoNothing();
	})();
	await value.ready;
}

export async function closeDatabase() {
	const entry = state.__ferrixDatabase;
	delete state.__ferrixDatabase;
	if (!entry) return;
	if (entry.value.kind === 'pglite') await entry.value.client.close();
	else await entry.value.pool.end();
}
