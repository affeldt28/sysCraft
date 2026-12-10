import { createFileRoute } from '@tanstack/react-router';

async function handler({ request }: { request: Request }) {
	const { initializeDatabase } = await import('@/lib/server/db');
	await initializeDatabase();
	const { auth } = await import('@/lib/server/auth');
	const action = new URL(request.url).pathname.endsWith('/sign-in/email')
		? 'auth.sign-in'
		: new URL(request.url).pathname.endsWith('/sign-out')
			? 'auth.sign-out'
			: null;
	const actor =
		action === 'auth.sign-out'
			? ((await auth().api.getSession({ headers: request.headers }))?.user.id ?? 'anonymous')
			: 'anonymous';
	const response = await auth().handler(request);
	if (request.method === 'POST' && action) {
		const requestId = crypto.randomUUID();
		const { logEvent } = await import('@/lib/server/logger');
		response.headers.set('x-request-id', requestId);
		logEvent(response.ok ? 'info' : 'warn', 'syscraft-web', 'auth', {
			requestId,
			operation: action,
			result: response.status,
		});
		if (!response.ok || action === 'auth.sign-out') {
			const { audit } = await import('@/lib/server/infrastructure');
			await audit(actor, action, 'session', null, response.ok ? 'Success' : 'Rejected');
		}
	}
	response.headers.set('cache-control', 'no-store');
	return response;
}
export const Route = createFileRoute('/api/auth/$')({
	server: { handlers: { GET: handler, POST: handler } },
});
