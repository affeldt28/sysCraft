import { createFileRoute } from '@tanstack/react-router';
import { creditsData } from '@/lib/credits';

export const Route = createFileRoute('/api/credits')({
	server: {
		handlers: {
			GET: async () =>
				new Response(JSON.stringify(creditsData), {
					status: 200,
					headers: {
						'Content-Type': 'application/json; charset=utf-8',
						'Cache-Control': 'public, max-age=300',
					},
				}),
		},
	},
});
