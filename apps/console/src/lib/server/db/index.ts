import '@tanstack/react-start/server-only';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle as postgresDrizzle } from 'drizzle-orm/node-postgres';
import { drizzle as pgliteDrizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';
import * as schema from './schema';

function configuredPoolMax(): number {
	const raw = Number(process.env.SYSCRAFT_DB_POOL_MAX ?? 16);
	if (!Number.isFinite(raw)) return 16;
	return Math.min(64, Math.max(4, Math.trunc(raw)));
}

export function createDatabase(connectionString: string) {
	const pool = new Pool({
		connectionString,
		max: configuredPoolMax(),
		idleTimeoutMillis: 30_000,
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
	__sysCraftDatabase?: { key: string; value: Database };
};
export function managedDevelopment(env: Record<string, string | undefined> = process.env) {
	return (
		env.NODE_ENV !== 'production' &&
		env.SYSCRAFT_DEV_MANAGED === '1' &&
		Boolean(env.SYSCRAFT_DEV_DATABASE)
	);
}
export function database() {
	if (process.env.NODE_ENV === 'production' && process.env.SYSCRAFT_DEV_MANAGED === '1')
		throw new Error('Managed PGlite development cannot run in production');
	const dev = managedDevelopment();
	const key = dev
		? `pglite:${process.env.SYSCRAFT_DEV_DATABASE}`
		: `postgres:${process.env.DATABASE_URL}`;
	if (state.__sysCraftDatabase?.key === key) return state.__sysCraftDatabase.value;
	if (state.__sysCraftDatabase)
		throw new Error('Restart the server after changing database configuration');
	if (!dev && !process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
	const value = dev
		? createDevelopmentDatabase(process.env.SYSCRAFT_DEV_DATABASE!)
		: createDatabase(process.env.DATABASE_URL!);
	state.__sysCraftDatabase = { key, value };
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
	})().catch((error) => {
		value.ready = undefined;
		throw error;
	});
	await value.ready;
}

export function expectedMigrationCount(): number {
	for (const candidate of [
		resolve(process.cwd(), 'drizzle/meta/_journal.json'),
		resolve(process.cwd(), 'apps/console/drizzle/meta/_journal.json'),
	]) {
		try {
			const raw = JSON.parse(readFileSync(candidate, 'utf8')) as { entries?: unknown[] };
			if (Array.isArray(raw.entries) && raw.entries.length > 0) return raw.entries.length;
		} catch {
			// Try next path candidate.
		}
	}
	return 1;
}

export async function checkMigrationState(): Promise<{
	applied: number;
	expected: number;
	ok: boolean;
}> {
	const expected = expectedMigrationCount();
	const value = database();
	const result = await value.db.execute(
		sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`,
	);
	const rows = (result as { rows?: Array<{ count?: unknown }> }).rows ?? [];
	const applied = Number(rows[0]?.count ?? 0);
	return { applied, expected, ok: applied >= expected };
}

export async function closeDatabase() {
	const entry = state.__sysCraftDatabase;
	delete state.__sysCraftDatabase;
	if (!entry) return;
	if (entry.value.kind === 'pglite') await entry.value.client.close();
	else await entry.value.pool.end();
}
