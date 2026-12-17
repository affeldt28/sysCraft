import '@tanstack/react-start/server-only';
import { readFile } from 'node:fs/promises';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import {
	type AgentStatus,
	agentIdentitySchema,
	checkAgentCompatibility,
} from '@syscraft/api-contract';
import type { z } from 'zod';
import { enrollments } from './enrollment';
import { ControlError, errorCodes } from './errors';
import { recordAgentRpcMetric } from './metrics';
import { capability } from './operation-security';

const IDENTITY_CACHE_TTL_MS = 30_000;
const IDENTITY_CACHE_MAX = 512;
const identityCache = new Map<string, { data: AgentStatus; expiresAt: number }>();
const identityInflight = new Map<string, Promise<AgentStatus>>();

export function invalidateAgentIdentityCache(ref?: string): void {
	if (!ref) {
		identityCache.clear();
		identityInflight.clear();
		return;
	}
	for (const key of identityCache.keys()) {
		if (key.startsWith(`${ref}:`)) identityCache.delete(key);
	}
	for (const key of identityInflight.keys()) {
		if (key.startsWith(`${ref}:`)) identityInflight.delete(key);
	}
}

export async function requestAgent(
	ref: string,
	path: string,
	requestId: string,
	env: Record<string, string | undefined> = process.env,
	timeoutMs = 10000,
	mutation?: { body: string },
): Promise<unknown> {
	try {
		const value = await requestAgentInner(ref, path, requestId, env, timeoutMs, mutation);
		recordAgentRpcMetric(true);
		return value;
	} catch (error) {
		recordAgentRpcMetric(false);
		throw error;
	}
}

async function requestAgentInner(
	ref: string,
	path: string,
	requestId: string,
	env: Record<string, string | undefined> = process.env,
	timeoutMs = 10000,
	mutation?: { body: string },
): Promise<unknown> {
	if (
		!(mutation
			? [
					'/api/v1/docker/operations',
					'/api/v1/databases/probe',
					'/api/v1/databases/catalog',
					'/api/v1/agent/update',
					'/api/v1/system/packages',
				].includes(path) || /^\/api\/v1\/websites\/[a-f0-9-]{36}\/files$/.test(path)
			: /^\/api\/v1\/(security(?:\/(?:hardening|[a-f0-9-]{36}))?|proxy\/[a-f0-9-]{36}|websites(?:\/[a-f0-9-]{36}(?:\/files(?:\?op=(?:list|read|download)(?:&path=[a-zA-Z0-9._~/%+-]{0,1024})?)?)?)?|status|agent\/updates|system\/(info|metrics|disks|services|packages|package-jobs\/[a-f0-9-]{36})|docker\/(?:images|volumes|networks)|docker\/containers(?:\/[a-fA-F0-9]{12,64}(?:\/(stats|logs)(?:\?tail=\d{1,3})?)?)?)$/.test(
					path,
				))
	)
		throw new ControlError('validation_error', requestId);

	if (ref.startsWith('remote:')) {
		const { resolveOutboundCredential } = await import('./agent-credentials');
		const { dispatchTunnelRequest } = await import('./agent-tunnel');
		const cred = await resolveOutboundCredential(ref, env);
		if (!cred) throw new ControlError('agent_unavailable', requestId);
		const headers: Record<string, string> = {
			authorization: `Bearer ${cred.token}`,
			'x-request-id': requestId,
			...(mutation
				? (() => {
						const cap = capability(cred.token, cred.identity, mutation.body);
						return {
							'content-type': 'application/json',
							'x-syscraft-expires': cap.expires,
							'x-syscraft-capability': cap.signature,
						};
					})()
				: {}),
		};
		const reply = await dispatchTunnelRequest(
			cred.serverId,
			cred.identity,
			mutation ? 'POST' : 'GET',
			path,
			headers,
			requestId,
			timeoutMs,
			mutation?.body,
		);
		let value: unknown;
		try {
			value = JSON.parse(reply.body);
		} catch {
			throw new ControlError('agent_unavailable', requestId);
		}
		if (reply.status !== 200) {
			const code = (value as { error?: { code?: string } })?.error?.code;
			throw new ControlError(
				errorCodes.includes(code as (typeof errorCodes)[number])
					? (code as (typeof errorCodes)[number])
					: 'agent_unavailable',
				requestId,
			);
		}
		return value;
	}

	const config = enrollments(env)[ref];
	if (!config) throw new ControlError('validation_error', requestId);
	const token = env[config.tokenEnv];
	if (!token || !/^[a-f0-9]{64}$/.test(token))
		throw new ControlError('agent_unavailable', requestId);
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
		signal: AbortSignal.timeout(Math.min(120_000, Math.max(1, timeoutMs))),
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
	options?: { skipCache?: boolean },
) {
	const expectedIdentity = ref.startsWith('remote:')
		? await (await import('./agent-credentials')).resolveAgentIdentity(ref, env)
		: enrollments(env)[ref]?.identity;
	if (!expectedIdentity) throw new ControlError('agent_unavailable', requestId);

	const cacheKey = `${ref}:${expectedIdentity}`;
	const now = Date.now();
	const cached =
		!options?.skipCache && path !== '/api/v1/status' ? identityCache.get(cacheKey) : undefined;
	let statusData: AgentStatus;
	if (cached && cached.expiresAt > now) {
		statusData = cached.data;
	} else {
		let pending = identityInflight.get(cacheKey);
		if (!pending) {
			pending = (async () => {
				const identity = agentIdentitySchema.safeParse(
					await requestAgent(ref, '/api/v1/status', requestId, env),
				);
				if (!identity.success || identity.data.identity !== expectedIdentity) {
					identityCache.delete(cacheKey);
					throw new ControlError('agent_unavailable', requestId);
				}
				if (
					!checkAgentCompatibility(identity.data.api_version, identity.data.version)
						.compatible
				) {
					identityCache.delete(cacheKey);
					throw new ControlError('unsupported_operation', requestId);
				}
				if (identityCache.size >= IDENTITY_CACHE_MAX) {
					const oldest = identityCache.keys().next().value;
					if (oldest !== undefined) identityCache.delete(oldest);
				}
				identityCache.set(cacheKey, {
					data: identity.data,
					expiresAt: Date.now() + IDENTITY_CACHE_TTL_MS,
				});
				return identity.data;
			})().finally(() => {
				if (identityInflight.get(cacheKey) === pending) {
					identityInflight.delete(cacheKey);
				}
			});
			identityInflight.set(cacheKey, pending);
		}
		statusData = await pending;
	}

	try {
		const result = schema.safeParse(
			path === '/api/v1/status' ? statusData : await requestAgent(ref, path, requestId, env),
		);
		if (!result.success) throw new ControlError('agent_unavailable', requestId);
		return result.data;
	} catch (error) {
		if (path !== '/api/v1/status') identityCache.delete(cacheKey);
		throw error;
	}
}

// Streaming uses the same enrolled private transport, never a browser-supplied URL.
export async function agentLogStream(ref: string, id: string, tail: number, signal: AbortSignal) {
	if (!/^[a-fA-F0-9]{12,64}$/.test(id) || !Number.isInteger(tail) || tail < 1 || tail > 500)
		throw new ControlError('validation_error');
	if (ref.startsWith('remote:')) throw new ControlError('unsupported_operation');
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
