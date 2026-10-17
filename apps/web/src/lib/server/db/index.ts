import '@tanstack/react-start/server-only';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

let instance: ReturnType<typeof createDatabase> | undefined;
export function createDatabase(connectionString: string) {
	const pool = new Pool({
		connectionString,
		max: 8,
		connectionTimeoutMillis: 5000,
		statement_timeout: 10000,
	});
	return { db: drizzle(pool, { schema }), pool };
}
export function database() {
	if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required in live mode');
	return (instance ??= createDatabase(process.env.DATABASE_URL));
}
