import '@tanstack/react-start/server-only';
import { readFile } from 'node:fs/promises';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { agentIdentitySchema } from '@syscraft/api-contract';
import type { z } from 'zod';
import { enrollments } from './enrollment';
import { ControlError, errorCodes } from './errors';
import { capability } from './operation-security';

export async function requestAgent(
	ref: string,
	path: string,
	requestId: string,
	env: Record<string, string | undefined> = process.env,
	timeoutMs = 10000,
	mutation?: { body: string },
): Promise<unknown> {
	const config = enrollments(env)[ref];
	if (!config) throw new ControlError('validation_error', requestId);
	const token = env[config.tokenEnv];
	if (!token || !/^[a-f0-9]{64}$/.test(token))
		throw new ControlError('agent_unavailable', requestId);
	if (
		!(mutation
			? [
					'/api/v1/docker/operations',
					'/api/v1/databases/probe',
					'/api/v1/databases/catalog',
				].includes(path)
			: /^\/api\/v1\/(security(?:\/(?:hardening|[a-f0-9-]{36}))?|proxy\/[a-f0-9-]{36}|websites(?:\/[a-f0-9-]{36})?|status|system\/(info|metrics|disks|services)|docker\/(?:images|volumes|networks)|docker\/containers(?:\/[a-fA-F0-9]{12,64}(?:\/(stats|logs)(?:\?tail=\d{1,3})?)?)?)$/.test(
					path,
				))
	)
		throw new ControlError('validation_error', requestId);
	const options: RequestOptions = {
		method: mutation ? 'POST' : 'GET',
		path,
		headers: {
			authorization: `Bearer ${token}`,
			'x-request-id': requestId,
			...(mutation
				? (() => {
						const cap = capability(token, config.identity, mutation.body);
						return {
							'content-type': 'application/json',
							'x-syscraft-expires': cap.expires,
							'x-syscraft-capability': cap.signature,
						};
					})()
				: {}),
		},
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
		request.end(mutation?.body);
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

// Streaming uses the same enrolled private transport, never a browser-supplied URL.
export async function agentLogStream(ref: string, id: string, tail: number, signal: AbortSignal) {
	if (!/^[a-fA-F0-9]{12,64}$/.test(id) || !Number.isInteger(tail) || tail < 1 || tail > 500)
		throw new ControlError('validation_error');
	const requestId = crypto.randomUUID();
	await agentQuery(ref, '/api/v1/status', agentIdentitySchema, requestId);
	const config = enrollments(process.env)[ref]!;
	const token = process.env[config.tokenEnv]!;
	const options: RequestOptions = {
		method: 'GET',
		path: `/api/v1/docker/containers/${id}/logs/follow?tail=${tail}`,
		headers: { authorization: `Bearer ${token}`, 'x-request-id': requestId },
		signal,
	};
	const tls =
		config.transport === 'mtls'
			? {
					ca: await readFile(config.caFile),
					cert: await readFile(config.certFile),
					key: await readFile(config.keyFile),
					rejectUnauthorized: true,
				}
			: {};
	if (config.transport === 'unix') options.socketPath = config.socket;
	return new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
		const onResponse = (response: import('node:http').IncomingMessage) => {
			if (
				response.statusCode !== 200 ||
				!response.headers['content-type']?.startsWith('text/event-stream')
			) {
				response.destroy();
				reject(new ControlError('agent_unavailable'));
				return;
			}
			resolve(Readable.toWeb(response) as ReadableStream<Uint8Array>);
		};
		const outgoing =
			config.transport === 'unix'
				? httpRequest(options, onResponse)
				: httpsRequest(new URL(config.origin), { ...options, ...tls }, onResponse);
		outgoing.on('error', () => reject(new ControlError('agent_unavailable')));
		outgoing.end();
	});
}
