import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agent/heartbeat')({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const { authenticateOutboundAgent } = await import(
					'@/lib/server/agent-credentials'
				);
				const { recordAgentHeartbeat } = await import('@/lib/server/fleet');
				const { failure, statuses } = await import('@/lib/server/errors');
				try {
					const body = await request.text();
					if (Buffer.byteLength(body, 'utf8') > 32768) {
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
					const agent = await authenticateOutboundAgent(
						request.headers,
						'POST',
						'/api/agent/heartbeat',
						body,
					);
					const response = await recordAgentHeartbeat(
						agent.serverId,
						agent.agentIdentity,
						JSON.parse(body),
						agent.rotating && agent.usedPreviousToken
							? { pendingToken: agent.activeToken, expiresAt: agent.expiresAt }
							: undefined,
					);
					return Response.json(response, {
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
