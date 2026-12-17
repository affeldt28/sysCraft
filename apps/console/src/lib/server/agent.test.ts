import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentIdentitySchema, systemMetricsSchema } from '@syscraft/api-contract';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { agentQuery, invalidateAgentIdentityCache, requestAgent } from './agent';
import { enrollments, validateRegistration } from './enrollment';

it('only accepts enrolled endpoint references and secure transports', () => {
	expect(() =>
		validateRegistration(
			{ name: 'Host', hostname: 'host', endpointRef: 'http://127.0.0.1' },
			{},
		),
	).toThrow();
	expect(() =>
		validateRegistration({ name: 'Host', hostname: 'host', endpointRef: 'unknown' }, {}),
	).toThrow();
	expect(
		validateRegistration({ name: 'Host', hostname: 'host', endpointRef: 'local' }, {})
			.endpointRef,
	).toBe('local');
	expect(() =>
		enrollments({
			SYSCRAFT_AGENTS: JSON.stringify({
				remote: {
					transport: 'mtls',
					identity: 'r',
					tokenEnv: 'TOKEN',
					origin: 'http://169.254.169.254',
					caFile: '/ca',
					certFile: '/cert',
					keyFile: '/key',
				},
			}),
		}),
	).toThrow();
	expect(() =>
		enrollments({
			SYSCRAFT_AGENTS: JSON.stringify({
				local: { transport: 'unix', identity: 'r', tokenEnv: 'TOKEN', socket: 'relative' },
			}),
		}),
	).toThrow();
});
it('authenticates over a Unix socket, verifies identity and rejects malformed responses', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-agent-test-'));
	const socket = join(directory, 'agent.sock');
	const env = {
		SYSCRAFT_AGENT_SOCKET: socket,
		SYSCRAFT_AGENT_TOKEN: 'a'.repeat(64),
		SYSCRAFT_AGENT_ID: 'test-agent',
	};
	let identity = 'test-agent';
	let responseStatus = 200;
	let stalled = false;
	let statusHits = 0;
	const server = createServer((request, response) => {
		expect(request.headers.authorization).toBe(`Bearer ${env.SYSCRAFT_AGENT_TOKEN}`);
		expect(request.headers['x-request-id']).toBe('test-request');
		if (stalled) return;
		if (request.url?.endsWith('/status')) statusHits += 1;
		response.setHeader('content-type', 'application/json');
		response.statusCode = responseStatus;
		response.end(
			JSON.stringify(
				responseStatus !== 200
					? { error: { code: 'docker_unavailable' } }
					: request.url?.endsWith('/status')
						? {
								api_version: 'v1',
								status: 'healthy',
								service: 'syscraft-agent',
								version: '0.1.0',
								identity,
							}
						: { invalid: true },
			),
		);
	});
	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(socket, resolve);
		});
		expect(
			(await agentQuery('local', '/api/v1/status', agentIdentitySchema, 'test-request', env))
				.identity,
		).toBe('test-agent');
		for (const path of [
			'/api/v1/security',
			'/api/v1/security/hardening',
			`/api/v1/security/${crypto.randomUUID()}`,
		]) {
			await expect(requestAgent('local', path, 'test-request', env)).resolves.toEqual({
				invalid: true,
			});
		}
		for (const path of [
			'/api/v1/security/untrusted',
			'/api/v1/security/../status',
			'/api/v1/security/hardening?url=http://example.test',
			'/api/v1/security//hardening',
		]) {
			await expect(requestAgent('local', path, 'test-request', env)).rejects.toMatchObject({
				code: 'validation_error',
			});
		}
		await expect(
			agentQuery('local', '/api/v1/system/metrics', systemMetricsSchema, 'test-request', env),
		).rejects.toMatchObject({ code: 'agent_unavailable' });
		identity = 'wrong-agent';
		await expect(
			agentQuery('local', '/api/v1/status', agentIdentitySchema, 'test-request', env),
		).rejects.toMatchObject({ code: 'agent_unavailable' });
		responseStatus = 503;
		await expect(
			requestAgent('local', '/api/v1/docker/containers', 'test-request', env),
		).rejects.toMatchObject({ code: 'docker_unavailable' });
		await expect(
			requestAgent('local', '/../../etc/passwd', 'test-request', env),
		).rejects.toMatchObject({ code: 'validation_error' });
		identity = 'test-agent';
		responseStatus = 200;
		invalidateAgentIdentityCache('local');
		statusHits = 0;
		const concurrent = await Promise.all(
			Array.from({ length: 4 }, () =>
				agentQuery(
					'local',
					'/api/v1/security',
					z.object({ invalid: z.boolean() }),
					'test-request',
					env,
				),
			),
		);
		expect(concurrent).toEqual([
			{ invalid: true },
			{ invalid: true },
			{ invalid: true },
			{ invalid: true },
		]);
		expect(statusHits).toBe(1);
		stalled = true;
		await expect(
			requestAgent('local', '/api/v1/status', 'test-request', env, 15),
		).rejects.toMatchObject({ code: 'request_timeout' });
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	}
	await expect(
		requestAgent('local', '/api/v1/status', 'test-request', env),
	).rejects.toMatchObject({ code: 'agent_unavailable' });
});
