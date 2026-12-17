import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/metrics')({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const {
					authorizeMetricsRequest,
					collectControlPlaneMetrics,
					formatPrometheusMetrics,
				} = await import('@/lib/server/metrics');
				const { failure, statuses } = await import('@/lib/server/errors');
				const { logEvent } = await import('@/lib/server/logger');
				if (!(await authorizeMetricsRequest(request.headers))) {
					return Response.json(
						{ error: { code: 'unauthorized', message: 'unauthorized', requestId } },
						{ status: 401, headers: { 'cache-control': 'no-store' } },
					);
				}
				try {
					const snapshot = await collectControlPlaneMetrics();
					const accept = request.headers.get('accept') ?? '';
					if (accept.includes('application/json')) {
						return Response.json(snapshot, {
							headers: { 'cache-control': 'no-store' },
						});
					}
					return new Response(formatPrometheusMetrics(snapshot), {
						status: 200,
						headers: {
							'content-type': 'text/plain; version=0.0.4; charset=utf-8',
							'cache-control': 'no-store',
						},
					});
				} catch (error) {
					const body = failure(error, requestId);
					logEvent('warn', 'syscraft-web', 'metrics_collect_failed', {
						requestId,
						errorCode: body.error.code,
						error,
					});
					return Response.json(body, {
						status: statuses[body.error.code],
						headers: { 'cache-control': 'no-store' },
					});
				}
			},
		},
	},
});
