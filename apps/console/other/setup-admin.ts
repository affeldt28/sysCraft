import { readFileSync } from 'node:fs';
import { hashPassword } from 'better-auth/crypto';
import { Pool } from 'pg';
import { z } from 'zod';

const email = z.email().parse(process.env.SYSCRAFT_ADMIN_EMAIL);
const name = z.string().trim().min(1).max(100).parse(process.env.SYSCRAFT_ADMIN_NAME);
const password = z
	.string()
	.min(12)
	.max(128)
	.parse(readFileSync(0, 'utf8').replace(/\r?\n$/, ''));
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const hash = await hashPassword(password);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
	await client.query('BEGIN');
	await client.query('SELECT pg_advisory_xact_lock(4711821)');
	const result = await client.query('SELECT id FROM "user" LIMIT 1');
	if (result.rowCount) throw new Error('An administrator already exists. Setup is closed.');
	const id = crypto.randomUUID();
	await client.query(
		'INSERT INTO "user" (id,name,email,email_verified,role) VALUES ($1,$2,$3,true,\'admin\')',
		[id, name, email],
	);
	await client.query(
		"INSERT INTO account (id,account_id,provider_id,user_id,password) VALUES ($1,$2,'credential',$2,$3)",
		[crypto.randomUUID(), id, hash],
	);
	await client.query(
		"INSERT INTO audit_events (id,actor,action,resource_type,resource_id,result) VALUES ($1,$2,'admin.setup','user',$2,'Success')",
		[crypto.randomUUID(), id],
	);
	await client.query('COMMIT');
	process.stdout.write('Initial administrator created. Public signup remains disabled.\n');
} catch (error) {
	await client.query('ROLLBACK');
	throw error;
} finally {
	client.release();
	await pool.end();
}
