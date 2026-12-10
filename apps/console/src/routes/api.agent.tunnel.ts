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
				const { failure, statuses } = await import('@/lib/server/errors');
				const { logEvent } = await import('@/lib/server/logger');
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
					const body = failure(error, requestId);
					logEvent('warn', 'syscraft-web', 'agent_tunnel_poll', {
						requestId,
						errorCode: body.error.code,
						result: 'rejected',
					});
					return Response.json(body, {
						status: statuses[body.error.code],
						headers: { 'cache-control': 'no-store' },
					});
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
				const { failure, statuses } = await import('@/lib/server/errors');
				const { logEvent } = await import('@/lib/server/logger');
				const { z } = await import('zod');
				try {
					const raw = await request.text();
					if (Buffer.byteLength(raw, 'utf8') > 2 * 1024 * 1024) {
						return Response.json(
							{
								error: {
									code: 'validation_error',
									message: 'reply too large',
									requestId,
								},
							},
							{ status: 400, headers: { 'cache-control': 'no-store' } },
						);
					}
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
						.parse(JSON.parse(raw));
					const accepted = submitTunnelReply(agent.serverId, agent.agentIdentity, reply);
					return Response.json(
						{ accepted },
						{ status: accepted ? 200 : 404, headers: { 'cache-control': 'no-store' } },
					);
				} catch (error) {
					const body = failure(error, requestId);
					logEvent('warn', 'syscraft-web', 'agent_tunnel_reply', {
						requestId,
						errorCode: body.error.code,
						result: 'rejected',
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
