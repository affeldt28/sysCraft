import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentIdentitySchema } from '@syscraft/api-contract';
import { expect, it } from 'vitest';
import { agentQuery } from './agent';

it('verifies a private mTLS gateway and presents its enrolled client certificate', async () => {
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
	const server = createServer(
		{ cert, key, ca: cert, requestCert: true, rejectUnauthorized: true },
		(request, response) => {
			expect((request.socket as import('node:tls').TLSSocket).authorized).toBe(true);
			response.setHeader('content-type', 'application/json');
			response.end(
				JSON.stringify({
					api_version: 'v1',
					status: 'healthy',
					service: 'syscraft-agent',
					version: '0.1.0',
					identity: 'remote-test',
				}),
			);
		},
	);
	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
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
		const wrongIdentity = {
			...env,
			SYSCRAFT_AGENTS: env.SYSCRAFT_AGENTS.replace('remote-test', 'wrong-identity'),
		};
		await expect(
			agentQuery('remote', '/api/v1/status', agentIdentitySchema, 'tls-test', wrongIdentity),
		).rejects.toMatchObject({ code: 'agent_unavailable' });
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	}
}, 15000);
