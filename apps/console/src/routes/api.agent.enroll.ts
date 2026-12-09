import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agent/enroll')({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const { completeAgentEnrollment } = await import('@/lib/server/fleet');
				const { failure, statuses } = await import('@/lib/server/errors');
				try {
					const raw = await request.text();
					if (Buffer.byteLength(raw, 'utf8') > 16384) {
						return Response.json(
							{
								error: {
									code: 'validation_error',
									message: 'payload too large',
									requestId,
								},
							},
							{ status: 400, headers: { 'cache-control': 'no-store' } },
						);
					}
					const result = await completeAgentEnrollment(JSON.parse(raw));
					return Response.json(result, {
						status: 200,
						headers: { 'cache-control': 'no-store' },
					});
				} catch (error) {
					const body = failure(error, requestId);
					return Response.json(body, {
						status: statuses[body.error.code],
						headers: { 'cache-control': 'no-store' },
					});
				}
			},
		},
	},
});
