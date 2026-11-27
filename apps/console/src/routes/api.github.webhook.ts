import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/github/webhook')({
	server: {
		handlers: {
			POST: async ({ request }) => {
				try {
					await (await import('@/lib/server/db')).initializeDatabase();
					return await (await import('@/lib/server/github')).githubWebhook(request);
				} catch {
					return new Response('Delivery could not be queued. Retry this delivery.', {
						status: 503,
					});
				}
			},
		},
	},
});
