import '@tanstack/react-start/server-only';
import { ControlError, failure, statuses } from './errors';
import { logEvent } from './logger';

export async function readBoundedText(
	request: Request,
	maxBytes: number,
	requestId: string,
): Promise<string> {
	const declaredLength = request.headers.get('content-length');
	if (declaredLength !== null) {
		const parsedLength = Number(declaredLength);
		if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
			throw new ControlError('validation_error', requestId);
		}
	}
	const raw = await request.text();
	if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
		throw new ControlError('validation_error', requestId);
	}
	return raw;
}

export function parseJsonBody(raw: string, requestId: string): unknown {
	try {
		return JSON.parse(raw);
	} catch {
		throw new ControlError('validation_error', requestId);
	}
}

export function agentErrorResponse(
	error: unknown,
	requestId: string,
	event: string,
	extra?: Record<string, unknown>,
): Response {
	const body = failure(error, requestId);
	logEvent('warn', 'syscraft-web', event, {
		requestId,
		...extra,
		errorCode: body.error.code,
		result: 'rejected',
	});
	return Response.json(body, {
		status: statuses[body.error.code],
		headers: { 'cache-control': 'no-store' },
	});
}
