import { createFileRoute } from '@tanstack/react-router';

const connections = new Map<string, number>();
export const Route = createFileRoute('/api/docker/logs')({
	server: {
		handlers: {
			GET: async ({ request }) => {
				const { requireSession } = await import('@/lib/server/authorization');
				const { hasPermission, requirePermission } = await import('@/lib/server/rbac');
				const { server, audit } = await import('@/lib/server/infrastructure');
				const { agentLogStream } = await import('@/lib/server/agent');
				const { auth } = await import('@/lib/server/auth');
				const { failure, statuses } = await import('@/lib/server/errors');
				const { z } = await import('zod');
				let release = () => {
					/* Nothing remains to release before a stream is acquired. */
				};
				try {
					const actor = await requireSession();
					await requirePermission(actor.id, 'infrastructure.read');
					const input = z
						.object({
							serverId: z.uuid(),
							id: z.string().regex(/^[a-fA-F0-9]{12,64}$/),
							tail: z.coerce.number().int().min(1).max(500).default(100),
						})
						.strict()
						.parse(Object.fromEntries(new URL(request.url).searchParams));
					if ((connections.get(actor.id) ?? 0) >= 4)
						return new Response('Too many log streams', { status: 429 });
					connections.set(actor.id, (connections.get(actor.id) ?? 0) + 1);
					const controller = new AbortController(),
						signal = AbortSignal.any([
							controller.signal,
							request.signal,
							AbortSignal.timeout(300000),
						]);
					let released = false;
					const timer = setInterval(() => {
						void auth()
							.api.getSession({ headers: request.headers })
							.then(async (session) => {
								if (session?.user.id !== actor.id) {
									controller.abort();
									return;
								}
								if (!(await hasPermission(actor.id, 'infrastructure.read'))) {
									controller.abort();
								}
							})
							.catch(() => controller.abort());
					}, 30000);
					release = () => {
						if (released) return;
						released = true;
						clearInterval(timer);
						const remaining = Math.max(0, (connections.get(actor.id) ?? 1) - 1);
						if (remaining) connections.set(actor.id, remaining);
						else connections.delete(actor.id);
						controller.abort();
					};
					signal.addEventListener('abort', () => release(), { once: true });
					const host = await server(input.serverId),
						stream = await agentLogStream(
							host.endpointRef,
							input.id,
							input.tail,
							signal,
						);
					await audit(
						actor.id,
						'container.logs.follow',
						'container',
						input.id,
						'Success',
						{ serverId: host.id, tail: input.tail },
					);
					const reader = stream.getReader();
					return new Response(
						new ReadableStream<Uint8Array>({
							async pull(output) {
								try {
									const next = await reader.read();
									if (next.done) {
										output.close();
										release();
									} else output.enqueue(next.value);
								} catch {
									output.error(new Error('Log connection ended'));
									release();
								}
							},
							async cancel() {
								release();
								await reader.cancel().catch(() => {
									/* Upstream may already be cancelled by the request signal. */
								});
							},
						}),
						{
							headers: {
								'content-type': 'text/event-stream',
								'cache-control': 'no-store',
								'x-accel-buffering': 'no',
							},
						},
					);
				} catch (error) {
					release();
					const result = failure(error, crypto.randomUUID());
					return Response.json(result, {
						status: statuses[result.error.code],
						headers: { 'cache-control': 'no-store' },
					});
				}
			},
		},
	},
});
