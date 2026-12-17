import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/github/webhook')({
	server: {
		handlers: {
			POST: async ({ request }) => {
				try {
					await (await import('@/lib/server/db')).initializeDatabase();
					return await (await import('@/lib/server/github')).githubWebhook(request);
				} catch (error) {
					const { ControlError, failure, statuses } = await import('@/lib/server/errors');
					const { logEvent } = await import('@/lib/server/logger');
					const requestId = crypto.randomUUID();
					if (error instanceof SyntaxError) {
						logEvent('warn', 'syscraft-web', 'github_webhook_rejected', {
							requestId,
							errorCode: 'validation_error',
						});
						return new Response('Invalid webhook payload.', {
							status: 400,
							headers: { 'cache-control': 'no-store' },
						});
					}
					const body = failure(error, requestId);
					logEvent('warn', 'syscraft-web', 'github_webhook_failed', {
						requestId,
						errorCode: body.error.code,
					});
					const status = error instanceof ControlError ? statuses[error.code] : 503;
					return new Response('Delivery could not be queued. Retry this delivery.', {
						status,
						headers: { 'cache-control': 'no-store' },
					});
				}
			},
		},
	},
});
