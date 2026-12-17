import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agent/enroll')({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const { agentRateLimit, rateLimitedResponse } = await import(
					'@/lib/server/rate-limit'
				);
				const limit = agentRateLimit('enroll', request.headers);
				if (!limit.allowed) return rateLimitedResponse(requestId, limit.retryAfterSeconds);
				const { completeAgentEnrollment } = await import('@/lib/server/fleet');
				const { agentErrorResponse, parseJsonBody, readBoundedText } = await import(
					'@/lib/server/agent-http'
				);
				const { logEvent } = await import('@/lib/server/logger');
				try {
					const raw = await readBoundedText(request, 16384, requestId);
					const result = await completeAgentEnrollment(parseJsonBody(raw, requestId));
					logEvent('info', 'syscraft-web', 'agent_enroll', {
						requestId,
						serverId: result.serverId,
						result: 'success',
					});
					return Response.json(result, {
						status: 200,
						headers: { 'cache-control': 'no-store' },
					});
				} catch (error) {
					return agentErrorResponse(error, requestId, 'agent_enroll');
				}
			},
		},
	},
});
