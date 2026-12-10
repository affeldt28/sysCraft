import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { SYSCRAFT_VERSION } from '@syscraft/api-contract';
import { createFileRoute } from '@tanstack/react-router';

function checkLocalConfiguration(): { ok: boolean; reason?: string } {
	if (process.env.NODE_ENV === 'production') {
		const authSecret = process.env.BETTER_AUTH_SECRET ?? '';
		if (authSecret.length < 32) {
			return { ok: false, reason: 'invalid_auth_secret' };
		}
		const encKey = process.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY ?? '';
		if (!/^[a-fA-F0-9]{64}$/.test(encKey)) {
			return { ok: false, reason: 'invalid_encryption_key' };
		}
	}
	return { ok: true };
}

async function probeLocalAgent(): Promise<'healthy' | 'unavailable' | 'unconfigured'> {
	const socketPath = process.env.SYSCRAFT_AGENT_SOCKET ?? '/run/syscraft/agent.sock';
	if (!socketPath || !existsSync(socketPath)) return 'unconfigured';
	return new Promise((resolve) => {
		const req = httpRequest(
			{ socketPath, path: '/health', method: 'GET', timeout: 1000 },
			(res) => {
				res.resume();
				resolve(res.statusCode === 200 ? 'healthy' : 'unavailable');
			},
		);
		req.on('timeout', () => {
			req.destroy();
			resolve('unavailable');
		});
		req.on('error', () => resolve('unavailable'));
		req.end();
	});
}

export const Route = createFileRoute('/ready')({
	server: {
		handlers: {
			GET: async () => {
				const checks: Record<string, string> = {
					database: 'unknown',
					migrations: 'unknown',
					configuration: 'unknown',
					worker: 'unknown',
				};
				try {
					const config = checkLocalConfiguration();
					checks.configuration = config.ok ? 'ok' : (config.reason ?? 'invalid');
					if (!config.ok) {
						return Response.json(
							{
								error: { code: 'unavailable', message: 'Application is not ready' },
								checks,
							},
							{ status: 503, headers: { 'cache-control': 'no-store' } },
						);
					}

					const { checkMigrationState, database, initializeDatabase } = await import(
						'@/lib/server/db'
					);
					await initializeDatabase();
					const { sql } = await import('drizzle-orm');
					await database().db.execute(sql`SELECT id FROM servers LIMIT 1`);
					checks.database = 'ok';

					const migrations = await checkMigrationState();
					checks.migrations = migrations.ok
						? 'ok'
						: `pending (${migrations.applied}/${migrations.expected})`;
					if (!migrations.ok) {
						return Response.json(
							{
								error: {
									code: 'unavailable',
									message: 'Database migrations are incomplete',
								},
								checks,
							},
							{ status: 503, headers: { 'cache-control': 'no-store' } },
						);
					}

					(await import('@/lib/server/operations')).ensureWorker();
					checks.worker = 'ok';
					const localAgent = await probeLocalAgent();

					return Response.json(
						{
							status: 'ready',
							version: SYSCRAFT_VERSION,
							checks,
							dependencies: { localAgent },
						},
						{ headers: { 'cache-control': 'no-store' } },
					);
				} catch {
					if (checks.database === 'unknown') checks.database = 'unavailable';
					return Response.json(
						{
							error: { code: 'unavailable', message: 'Application is not ready' },
							checks,
						},
						{ status: 503, headers: { 'cache-control': 'no-store' } },
					);
				}
			},
		},
	},
});
