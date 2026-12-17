import '@tanstack/react-start/server-only';

async function executeWithAuth<T>(
	mode: 'admin' | 'session',
	operation: string,
	fn: (
		actor: string,
		requestId: string,
		user: { id: string; name: string; email: string; role: string; isAdmin: boolean },
	) => Promise<T>,
) {
	const { requireAdmin, requireSession } = await import('./authorization');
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
		const user = mode === 'admin' ? await requireAdmin() : await requireSession();
		const data = await fn(user.id, requestId, user);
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
			...(result.error.code === 'internal_error' ? { error } : {}),
		});
		return { data: null, ...result };
	}
}

export async function run<T>(
	operation: string,
	fn: (actor: string, requestId: string) => Promise<T>,
) {
	return executeWithAuth('admin', operation, (actor, requestId) => fn(actor, requestId));
}

export async function runAuthenticated<T>(
	operation: string,
	fn: (
		actor: string,
		requestId: string,
		user: { id: string; name: string; email: string; role: string; isAdmin: boolean },
	) => Promise<T>,
) {
	return executeWithAuth('session', operation, fn);
}
