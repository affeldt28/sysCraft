import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/diagnostics')({
	server: {
		handlers: {
			GET: async () => {
				const { requireAdmin } = await import('@/lib/server/authorization');
				const { collectOperationalDiagnostics } = await import('@/lib/server/diagnostics');
				const { failure, statuses } = await import('@/lib/server/errors');
				try {
					await requireAdmin();
					const report = await collectOperationalDiagnostics();
					return Response.json(report, { headers: { 'cache-control': 'no-store' } });
				} catch (error) {
					const body = failure(error, crypto.randomUUID());
					return Response.json(body, {
						status: statuses[body.error.code],
						headers: { 'cache-control': 'no-store' },
					});
				}
			},
		},
	},
});
