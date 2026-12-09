import { z } from 'zod';
export const errorCodes = [
	'conflict',
	'database_instance_required',
	'unauthorized',
	'forbidden',
	'validation_error',
	'not_found',
	'agent_unavailable',
	'docker_unavailable',
	'infrastructure_unavailable',
	'unsupported_operation',
	'partial_failure',
	'request_timeout',
	'internal_error',
] as const;
export type ErrorCode = (typeof errorCodes)[number];
export class ControlError extends Error {
	constructor(
		public code: ErrorCode,
		public requestId: string = crypto.randomUUID(),
	) {
		super(code.replaceAll('_', ' '));
	}
}
export function failure(error: unknown, requestId: string) {
	const code =
		error instanceof ControlError
			? error.code
			: error instanceof z.ZodError
				? 'validation_error'
				: 'internal_error';
	return { error: { code, message: code.replaceAll('_', ' '), requestId } };
}
export const statuses: Record<ErrorCode, number> = {
	conflict: 409,
	database_instance_required: 409,
	unauthorized: 401,
	forbidden: 403,
	validation_error: 400,
	not_found: 404,
	agent_unavailable: 503,
	docker_unavailable: 503,
	infrastructure_unavailable: 503,
	unsupported_operation: 501,
	partial_failure: 207,
	request_timeout: 504,
	internal_error: 500,
};
