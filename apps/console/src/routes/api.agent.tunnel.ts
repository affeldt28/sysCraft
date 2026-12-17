import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/agent/tunnel')({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const { agentRateLimit, rateLimitedResponse } = await import(
					'@/lib/server/rate-limit'
				);
				const limit = agentRateLimit('tunnel', request.headers);
				if (!limit.allowed) return rateLimitedResponse(requestId, limit.retryAfterSeconds);
				const { authenticateOutboundAgent } = await import(
					'@/lib/server/agent-credentials'
				);
				const { pollTunnelRequest } = await import('@/lib/server/agent-tunnel');
				const { agentErrorResponse } = await import('@/lib/server/agent-http');
				try {
					const agent = await authenticateOutboundAgent(
						request.headers,
						'GET',
						'/api/agent/tunnel',
						'',
					);
					const envelope = await pollTunnelRequest(
						agent.serverId,
						agent.agentIdentity,
						15000,
					);
					if (!envelope) {
						return new Response(null, {
							status: 204,
							headers: { 'cache-control': 'no-store' },
						});
					}
					return Response.json(envelope, {
						status: 200,
						headers: { 'cache-control': 'no-store' },
					});
				} catch (error) {
					return agentErrorResponse(error, requestId, 'agent_tunnel_poll');
				}
			},
			POST: async ({ request }) => {
				const requestId = crypto.randomUUID();
				const { agentRateLimit, rateLimitedResponse } = await import(
					'@/lib/server/rate-limit'
				);
				const limit = agentRateLimit('tunnel', request.headers);
				if (!limit.allowed) return rateLimitedResponse(requestId, limit.retryAfterSeconds);
				const { authenticateOutboundAgent } = await import(
					'@/lib/server/agent-credentials'
				);
				const { submitTunnelReply } = await import('@/lib/server/agent-tunnel');
				const { agentErrorResponse, parseJsonBody, readBoundedText } = await import(
					'@/lib/server/agent-http'
				);
				const { z } = await import('zod');
				try {
					const raw = await readBoundedText(request, 2 * 1024 * 1024, requestId);
					const agent = await authenticateOutboundAgent(
						request.headers,
						'POST',
						'/api/agent/tunnel',
						raw,
					);
					const reply = z
						.object({
							callId: z.uuid(),
							status: z.number().int().min(100).max(599),
							body: z.string(),
						})
						.strict()
						.parse(parseJsonBody(raw, requestId));
					const accepted = submitTunnelReply(agent.serverId, agent.agentIdentity, reply);
					return Response.json(
						{ accepted },
						{ status: accepted ? 200 : 404, headers: { 'cache-control': 'no-store' } },
					);
				} catch (error) {
					return agentErrorResponse(error, requestId, 'agent_tunnel_reply');
				}
			},
		},
	},
});
