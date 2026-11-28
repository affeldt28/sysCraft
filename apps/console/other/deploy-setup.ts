import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { prepareProduction } from '../../../ops/production/config';

const config = await prepareProduction(process.env);
const root = resolve(import.meta.dirname, '../../..');
const env = { ...process.env, ...config.app, ...config.composeEnv };
const compose = ['compose', '-f', resolve(root, 'ops/production/compose.yaml')];
function run(command: string, args: string[], input?: string) {
	return new Promise<void>((finished, reject) => {
		// Capture tool errors rather than echoing SQL, connection strings or secrets.
		const child = spawn(command, args, {
			cwd: resolve(root, 'apps/console'),
			env,
			stdio: ['pipe', 'ignore', 'ignore'],
		});
		child.on('error', () =>
			reject(new Error(`${command} could not start; check deployment prerequisites`)),
		);
		child.stdin.on('error', () => undefined);
		if (input) child.stdin.write(input);
		child.stdin.end();
		child.on('exit', (code) =>
			code === 0
				? finished()
				: reject(
						new Error(
							`${command} deployment step failed; inspect the managed service locally`,
						),
					),
		);
	});
}
process.stdout.write('Starting the managed production PostgreSQL instance…\n');
await run('docker', [...compose, 'up', '-d', '--wait', 'postgres']);
const password = await readFile(resolve(config.directory, 'syscraft-database-password'), 'utf8');
await run(
	'docker',
	[
		...compose,
		'exec',
		'-T',
		'--user',
		'postgres',
		'postgres',
		'sh',
		'/opt/syscraft/bootstrap.sh',
	],
	password,
);
await run('bun', ['other/migrate.ts']);
const pool = new Pool({ connectionString: config.app.DATABASE_URL });
try {
	const users = await pool.query('SELECT id FROM "user" LIMIT 1');
	if (!users.rowCount) {
		if (!process.env.SYSCRAFT_ADMIN_EMAIL || !process.env.SYSCRAFT_ADMIN_NAME)
			throw new Error(
				'Set SYSCRAFT_ADMIN_EMAIL and SYSCRAFT_ADMIN_NAME and provide the initial password on standard input',
			);
		const input = readFileSync(0, 'utf8');
		await run('bun', ['other/setup-admin.ts'], input);
	}
} finally {
	await pool.end();
}
await writeFile(
	resolve(config.directory, 'deployment.json'),
	JSON.stringify(
		{
			database: 'syscraft',
			role: 'syscraft_control',
			service: 'postgres',
			managed: true,
			origin: config.app.BETTER_AUTH_URL,
		},
		null,
		2,
	) + '\n',
	{ mode: 0o600 },
);
process.stdout.write(
	'Production database, migrations, administrator and private runtime configuration are ready.\nStart the web and agent services with their generated app.env and agent.env files.\n',
);
