import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/ready')({
	server: {
		handlers: {
			GET: async () => {
				try {
					const { dataMode } = await import('@/lib/runtime');
					if (dataMode(process.env) === 'live') {
						const { database, initializeDatabase } = await import('@/lib/server/db');
						await initializeDatabase();
						(await import('@/lib/server/operations')).ensureWorker();
						const { sql } = await import('drizzle-orm');
						await database().db.execute(sql`SELECT id FROM servers LIMIT 1`);
					}
					return Response.json(
						{ status: 'ready' },
						{ headers: { 'cache-control': 'no-store' } },
					);
				} catch {
					return Response.json(
						{ error: { code: 'unavailable', message: 'Application is not ready' } },
						{ status: 503, headers: { 'cache-control': 'no-store' } },
					);
				}
			},
		},
	},
});
