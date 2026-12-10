import '@tanstack/react-start/server-only';
export async function run<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	const { requireAdmin } = await import('./authorization');
	const { managedDevelopment } = await import('./db');
	const { failure, statuses } = await import('./errors');
	const { logEvent } = await import('./logger');
	const { recordRequestMetric } = await import('./metrics');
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
		const durationMs = Date.now() - started;
		recordRequestMetric(operation, durationMs, true);
		logEvent('info', 'syscraft-web', 'action', {
			requestId,
			operation,
			durationMs,
			result: 'success',
		});
		return { data, error: null };
	} catch (error) {
		const result = failure(error, requestId);
		const durationMs = Date.now() - started;
		setResponseStatus(statuses[result.error.code]);
		recordRequestMetric(operation, durationMs, false);
		logEvent('warn', 'syscraft-web', 'action', {
			requestId,
			operation,
			durationMs,
			result: result.error.code,
		});
		return { data: null, ...result };
	}
}
