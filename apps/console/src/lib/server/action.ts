import '@tanstack/react-start/server-only';
export async function run<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	const { requireAdmin } = await import('./authorization');
	const { managedDevelopment } = await import('./db');
	const { failure, statuses } = await import('./errors');
	const { setResponseHeader, setResponseStatus } = await import('@tanstack/react-start/server');
	const requestId = crypto.randomUUID();
	const started = Date.now();
	setResponseHeader('cache-control', 'no-store');
	setResponseHeader('x-request-id', requestId);
	try {
		const { getRequest } = await import('@tanstack/react-start/server');
		const request = getRequest();
		if (
			request.method === 'POST' &&
			!(await import('./request-policy')).sameOriginMutation(
				request.headers,
				process.env.BETTER_AUTH_URL ?? '',
				managedDevelopment(),
			)
		) {
			const { ControlError } = await import('./errors');
			throw new ControlError('forbidden');
		}
		const user = await requireAdmin();
		const data = await fn(user.id, requestId);
		process.stdout.write(
			`${JSON.stringify({ requestId, operation, durationMs: Date.now() - started, result: 'success' })}\n`,
		);
		return { data, error: null };
	} catch (error) {
		const result = failure(error, requestId);
		setResponseStatus(statuses[result.error.code]);
		process.stdout.write(
			`${JSON.stringify({ requestId, operation, durationMs: Date.now() - started, result: result.error.code })}\n`,
		);
		return { data: null, ...result };
	}
}
