import { readFileSync } from 'node:fs';
import { Pool } from 'pg';

async function run(script: string, input?: string) {
	const child = Bun.spawn(['bun', script], {
		cwd: '/workspace/apps/console',
		stdin: input === undefined ? 'ignore' : new Blob([input]),
		stdout: 'inherit',
		stderr: 'inherit',
	});
	if (await child.exited) throw new Error(`Deployment step failed: ${script}`);
}
await run('other/migrate.ts');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
	if (!(await pool.query('SELECT id FROM "user" LIMIT 1')).rowCount)
		await run('other/setup-admin.ts', readFileSync(0, 'utf8'));
} finally {
	await pool.end();
}
