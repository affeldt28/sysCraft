import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

async function run(script: string, input?: string) {
	const child = spawn('bun', [script], {
		cwd: '/workspace/apps/console',
		stdio: ['pipe', 'inherit', 'inherit'],
	});
	child.stdin.end(input);
	await new Promise<void>((resolve, reject) => {
		child.on('error', reject);
		child.on('exit', (code) =>
			code === 0 ? resolve() : reject(new Error(`Deployment step failed: ${script}`)),
		);
	});
}
await run('other/initialize-db.ts');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
	if (!(await pool.query('SELECT id FROM "user" LIMIT 1')).rowCount)
		await run('other/setup-admin.ts', readFileSync(0, 'utf8'));
	await pool.query(
		'INSERT INTO servers (id, name, hostname, endpoint_ref) VALUES ($1, $2, $3, $4) ON CONFLICT (endpoint_ref) DO NOTHING',
		[
			crypto.randomUUID(),
			'Local server',
			new URL(process.env.BETTER_AUTH_URL ?? '').hostname,
			'local',
		],
	);
} finally {
	await pool.end();
}
