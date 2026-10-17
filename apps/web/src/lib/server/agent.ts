import '@tanstack/react-start/server-only';
import { readFile } from 'node:fs/promises';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { agentIdentitySchema } from '@ferrix/api-contract';
import type { z } from 'zod';
import { enrollments } from './enrollment';
import { ControlError, errorCodes } from './errors';

export async function requestAgent(
	ref: string,
	path: string,
	requestId: string,
	env: Record<string, string | undefined> = process.env,
	timeoutMs = 10000,
): Promise<unknown> {
	const config = enrollments(env)[ref];
	if (!config) throw new ControlError('validation_error', requestId);
	const token = env[config.tokenEnv];
	if (!token || !/^[a-f0-9]{64}$/.test(token))
		throw new ControlError('agent_unavailable', requestId);
	if (
		!/^\/api\/v1\/(status|system\/(info|metrics|disks|services)|docker\/containers(?:\/[a-fA-F0-9]{12,64}(?:\/(stats|logs)(?:\?tail=\d{1,3})?)?)?)$/.test(
			path,
		)
	)
		throw new ControlError('validation_error', requestId);
	const options: RequestOptions = {
		method: 'GET',
		path,
		headers: { authorization: `Bearer ${token}`, 'x-request-id': requestId },
		signal: AbortSignal.timeout(Math.min(10000, Math.max(1, timeoutMs))),
	};
	if (config.transport === 'unix') options.socketPath = config.socket;
	const tls =
		config.transport === 'mtls'
			? {
					ca: await readFile(config.caFile),
					cert: await readFile(config.certFile),
					key: await readFile(config.keyFile),
					rejectUnauthorized: true,
				}
			: {};
	return new Promise((resolve, reject) => {
		const handle = (response: import('node:http').IncomingMessage) => {
			let size = 0;
			const chunks: Buffer[] = [];
			response.on('data', (chunk: Buffer) => {
				size += chunk.length;
				if (size > 2 * 1024 * 1024) response.destroy(new Error('response too large'));
				else chunks.push(chunk);
			});
			response.on('error', () => reject(new ControlError('agent_unavailable', requestId)));
			response.on('end', () => {
				let value: unknown;
				try {
					value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
				} catch {
					reject(new ControlError('agent_unavailable', requestId));
					return;
				}
				if (response.statusCode !== 200) {
					const code = (value as { error?: { code?: string } })?.error?.code;
					reject(
						new ControlError(
							errorCodes.includes(code as (typeof errorCodes)[number])
								? (code as (typeof errorCodes)[number])
								: 'agent_unavailable',
							requestId,
						),
					);
					return;
				}
				resolve(value);
			});
		};
		const request =
			config.transport === 'unix'
				? httpRequest(options, handle)
				: httpsRequest(new URL(config.origin), { ...options, ...tls }, handle);
		request.on('error', (error: Error) =>
			reject(
				new ControlError(
					error.name === 'AbortError' ? 'request_timeout' : 'agent_unavailable',
					requestId,
				),
			),
		);
		request.end();
	});
}
export async function agentQuery<T>(
	ref: string,
	path: string,
	schema: z.ZodType<T>,
	requestId: string,
	env: Record<string, string | undefined> = process.env,
) {
	const identity = agentIdentitySchema.safeParse(
		await requestAgent(ref, '/api/v1/status', requestId, env),
	);
	if (!identity.success || identity.data.identity !== enrollments(env)[ref]?.identity)
		throw new ControlError('agent_unavailable', requestId);
	const result = schema.safeParse(
		path === '/api/v1/status' ? identity.data : await requestAgent(ref, path, requestId, env),
	);
	if (!result.success) throw new ControlError('agent_unavailable', requestId);
	return result.data;
}
