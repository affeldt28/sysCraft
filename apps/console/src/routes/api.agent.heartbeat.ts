import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agent/heartbeat')({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const { agentRateLimit, rateLimitedResponse } = await import(
					'@/lib/server/rate-limit'
				);
				const limit = agentRateLimit('heartbeat', request.headers);
				if (!limit.allowed) return rateLimitedResponse(requestId, limit.retryAfterSeconds);
				const { authenticateOutboundAgent } = await import(
					'@/lib/server/agent-credentials'
				);
				const { recordAgentHeartbeat } = await import('@/lib/server/fleet');
				const { agentErrorResponse, parseJsonBody, readBoundedText } = await import(
					'@/lib/server/agent-http'
				);
				const { logEvent } = await import('@/lib/server/logger');
				let serverId: string | undefined;
				try {
					const body = await readBoundedText(request, 32768, requestId);
					const agent = await authenticateOutboundAgent(
						request.headers,
						'POST',
						'/api/agent/heartbeat',
						body,
					);
					serverId = agent.serverId;
					const response = await recordAgentHeartbeat(
						agent.serverId,
						agent.agentIdentity,
						parseJsonBody(body, requestId),
						agent.rotating && agent.usedPreviousToken
							? { pendingToken: agent.activeToken, expiresAt: agent.expiresAt }
							: undefined,
					);
					if (!response.compatible) {
						logEvent('warn', 'syscraft-web', 'agent_heartbeat_incompatible', {
							requestId,
							serverId,
							result: response.connectionState,
						});
					}
					return Response.json(response, {
						status: 200,
						headers: { 'cache-control': 'no-store' },
					});
				} catch (error) {
					return agentErrorResponse(
						error,
						requestId,
						'agent_heartbeat',
						serverId ? { serverId } : undefined,
					);
				}
			},
		},
	},
});
