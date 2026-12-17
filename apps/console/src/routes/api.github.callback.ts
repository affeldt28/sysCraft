import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/github/callback')({
	server: {
		handlers: {
			GET: async ({ request }) => {
				try {
					const { requireSession } = await import('@/lib/server/authorization');
					const { requirePermission } = await import('@/lib/server/rbac');
					const { completeGithub } = await import('@/lib/server/github');
					const actor = await requireSession();
					await requirePermission(actor.id, 'settings.manage');
					const url = new URL(request.url);
					await completeGithub(
						url.searchParams.get('code') ?? '',
						url.searchParams.get('state') ?? '',
						actor.id,
					);
					return new Response(null, {
						status: 303,
						headers: {
							location: '/settings/api?github=connected',
							'cache-control': 'no-store',
						},
					});
				} catch (error) {
					const { ControlError, failure, statuses } = await import('@/lib/server/errors');
					const { logEvent } = await import('@/lib/server/logger');
					const requestId = crypto.randomUUID();
					const body = failure(error, requestId);
					logEvent('warn', 'syscraft-web', 'github_callback_failed', {
						requestId,
						errorCode: body.error.code,
					});
					const status =
						error instanceof ControlError &&
						['unauthorized', 'forbidden'].includes(error.code)
							? statuses[error.code]
							: 400;
					return new Response(
						'GitHub App setup failed. Start again from application settings.',
						{ status, headers: { 'cache-control': 'no-store' } },
					);
				}
			},
		},
	},
});
