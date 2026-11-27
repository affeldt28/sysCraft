import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/api/github/callback')({
	server: {
		handlers: {
			GET: async ({ request }) => {
				try {
					const { requireAdmin } = await import('@/lib/server/authorization');
					const { completeGithub } = await import('@/lib/server/github');
					const actor = await requireAdmin(),
						url = new URL(request.url);
					await completeGithub(
						url.searchParams.get('code') ?? '',
						url.searchParams.get('state') ?? '',
						actor.id,
					);
					return new Response(null, {
						status: 303,
						headers: {
							location: '/settings?github=connected',
							'cache-control': 'no-store',
						},
					});
				} catch {
					return new Response(
						'GitHub App setup failed. Start again from application settings.',
						{ status: 400, headers: { 'cache-control': 'no-store' } },
					);
				}
			},
		},
	},
});
