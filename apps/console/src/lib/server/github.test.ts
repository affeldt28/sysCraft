import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import {
	githubDeploymentSchema,
	websiteCreateSchema,
	websiteRuntimeSchema,
} from '@syscraft/api-contract';
import { describe, expect, it } from 'vitest';
import { appJwt, verifyWebhook } from './github';
import { wordpressRuntime } from './websites';

const configuration = githubDeploymentSchema.parse({
	installation_id: 1,
	repository_id: 2,
	repository: 'owner/site',
	branch: 'main',
});
describe('GitHub deployment boundaries', () => {
	it('supports GitHub sites without WordPress credentials and requires repository configuration', () => {
		const runtime = {
			...wordpressRuntime.defaultConfiguration,
			type: 'github-static',
			github: configuration,
		};
		expect(
			websiteCreateSchema.safeParse({
				idempotencyKey: crypto.randomUUID(),
				name: 'Site',
				title: 'Site',
				description: '',
				serverId: crypto.randomUUID(),
				hostname: 'site.example.com',
				runtime,
			}).success,
		).toBe(true);
		expect(websiteRuntimeSchema.safeParse({ ...runtime, github: undefined }).success).toBe(
			false,
		);
		expect(websiteRuntimeSchema.safeParse({ ...runtime, type: 'wordpress' }).success).toBe(
			false,
		);
		for (const root of ['../private', '/etc', 'apps/../../secrets', 'a//b']) {
			expect(githubDeploymentSchema.safeParse({ ...configuration, root }).success).toBe(
				false,
			);
		}
	});
	it('verifies signed webhook bytes and rejects malformed or tampered signatures', () => {
		const body = '{"ref":"refs/heads/main"}',
			secret = 'private-webhook-secret';
		const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
		expect(verifyWebhook(body, signature, secret)).toBe(true);
		expect(verifyWebhook(`${body} `, signature, secret)).toBe(false);
		expect(verifyWebhook(body, 'sha256=abc', secret)).toBe(false);
	});
	it('signs a short-lived app JWT with a private RSA key', () => {
		const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
		const token = appJwt({
			id: 42,
			pem: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
		});
		const [header, payload, signature] = token.split('.');
		const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
		expect(claims.iss).toBe('42');
		expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
		expect(
			verify(
				'RSA-SHA256',
				Buffer.from(`${header}.${payload}`),
				keys.publicKey,
				Buffer.from(signature!, 'base64url'),
			),
		).toBe(true);
	});
});
