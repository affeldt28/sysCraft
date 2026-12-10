import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/metrics')({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const {
					authorizeMetricsRequest,
					collectControlPlaneMetrics,
					formatPrometheusMetrics,
				} = await import('@/lib/server/metrics');
				if (!(await authorizeMetricsRequest(request.headers))) {
					return Response.json(
						{ error: { code: 'unauthorized', message: 'unauthorized' } },
						{ status: 401, headers: { 'cache-control': 'no-store' } },
					);
				}
				const snapshot = await collectControlPlaneMetrics();
				const accept = request.headers.get('accept') ?? '';
				if (accept.includes('application/json')) {
					return Response.json(snapshot, { headers: { 'cache-control': 'no-store' } });
				}
				return new Response(formatPrometheusMetrics(snapshot), {
					status: 200,
					headers: {
						'content-type': 'text/plain; version=0.0.4; charset=utf-8',
						'cache-control': 'no-store',
					},
				});
			},
		},
	},
});
