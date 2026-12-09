import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentIdentitySchema } from '@syscraft/api-contract';
import { expect, it } from 'vitest';
import { agentQuery, requestAgent } from './agent';

it('verifies a private mTLS gateway, supports signed POST routes, and enforces method restrictions', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-mtls-'));
	const certFile = join(directory, 'certificate.pem');
	const keyFile = join(directory, 'private.key');
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-days',
			'1',
			'-subj',
			'/CN=127.0.0.1',
			'-addext',
			'subjectAltName=IP:127.0.0.1',
			'-keyout',
			keyFile,
			'-out',
			certFile,
		],
		{ stdio: 'ignore' },
	);
	const cert = await readFile(certFile);
	const key = await readFile(keyFile);
	const seen: Array<{ method: string; url: string; signed: boolean }> = [];
	const server = createServer(
		{ cert, key, ca: cert, requestCert: true, rejectUnauthorized: true },
		(request, response) => {
			expect((request.socket as import('node:tls').TLSSocket).authorized).toBe(true);
			const url = request.url ?? '';
			const method = request.method ?? 'GET';
			const signed = Boolean(
				request.headers['x-syscraft-expires'] && request.headers['x-syscraft-capability'],
			);
			seen.push({ method, url, signed });
			response.setHeader('content-type', 'application/json');
			if (
				method === 'POST' &&
				![
					'/api/v1/docker/operations',
					'/api/v1/databases/probe',
					'/api/v1/databases/catalog',
				].includes(url)
			) {
				response.statusCode = 405;
				response.end(JSON.stringify({ error: { code: 'method_not_allowed' } }));
				return;
			}
			response.end(
				JSON.stringify(
					url === '/api/v1/status'
						? {
								api_version: 'v1',
								status: 'healthy',
								service: 'syscraft-agent',
								version: '0.1.0',
								identity: 'remote-test',
							}
						: { ok: true, url, method },
				),
			);
		},
	);
	try {
		await new Promise<void>((resolveListen, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolveListen);
		});
		const port = (server.address() as import('node:net').AddressInfo).port;
		const env = {
			REMOTE_TOKEN: 'b'.repeat(64),
			SYSCRAFT_AGENTS: JSON.stringify({
				remote: {
					transport: 'mtls',
					identity: 'remote-test',
					tokenEnv: 'REMOTE_TOKEN',
					origin: `https://127.0.0.1:${port}`,
					caFile: certFile,
					certFile,
					keyFile,
				},
			}),
		};
		expect(
			(await agentQuery('remote', '/api/v1/status', agentIdentitySchema, 'tls-test', env))
				.identity,
		).toBe('remote-test');
		for (const postPath of [
			'/api/v1/docker/operations',
			'/api/v1/databases/probe',
			'/api/v1/databases/catalog',
		]) {
			const res = await requestAgent('remote', postPath, 'tls-post', env, 5000, {
				body: JSON.stringify({ check: true }),
			});
			expect(res).toEqual({ ok: true, url: postPath, method: 'POST' });
		}
		expect(seen.filter((entry) => entry.method === 'POST').every((e) => e.signed)).toBe(true);
		await expect(
			requestAgent('remote', '/api/v1/status', 'tls-bad-post', env, 5000, {
				body: '{}',
			}),
		).rejects.toMatchObject({ code: 'validation_error' });
		const wrongIdentity = {
			...env,
			SYSCRAFT_AGENTS: env.SYSCRAFT_AGENTS.replace('remote-test', 'wrong-identity'),
		};
		await expect(
			agentQuery('remote', '/api/v1/status', agentIdentitySchema, 'tls-test', wrongIdentity),
		).rejects.toMatchObject({ code: 'agent_unavailable' });
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);

it('documents strict method and body-size restrictions in ops/agent-gateway.nginx.conf', async () => {
	const config = await readFile(resolve('../../ops/agent-gateway.nginx.conf'), 'utf8');
	expect(config).toContain('ssl_verify_client on;');
	expect(config).toContain('location = /api/v1/docker/operations');
	expect(config).toContain('location = /api/v1/databases/probe');
	expect(config).toContain('location = /api/v1/databases/catalog');
	expect(config).toContain('client_max_body_size 64k;');
	expect(config).toContain('client_max_body_size 4k;');
	expect(config).toContain('proxy_set_header X-SysCraft-Capability $http_x_syscraft_capability;');
	expect(config).toContain('limit_except POST { deny all; }');
	expect(config).toContain('limit_except GET { deny all; }');
	expect(config).not.toMatch(/location\s+\/api\/v1\/\s*\{/);
	expect(config).toContain('location / { return 404; }');
});
