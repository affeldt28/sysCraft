import { createFileRoute } from '@tanstack/react-router';
export const Route = createFileRoute('/health')({
	server: {
		handlers: {
			GET: () =>
				Response.json(
					{ status: 'healthy', service: 'syscraft-web' },
					{ headers: { 'cache-control': 'no-store' } },
				),
		},
	},
});
