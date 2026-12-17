import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { generateSbom } from '../../../../../ops/release/generate-sbom';
import { parseJsonBody, readBoundedText } from './agent-http';
import { verifySignedAgentRelease } from './fleet';
import { agentRateLimit, FixedWindowRateLimiter } from './rate-limit';

describe('step 4 security hardening', () => {
	it('enforces bounded fixed-window rate limits with retry-after calculation', () => {
		const limiter = new FixedWindowRateLimiter(3, 60_000);
		expect(limiter.check('10.0.0.1', 1000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
		expect(limiter.check('10.0.0.1', 2000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
		expect(limiter.check('10.0.0.1', 3000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
		const denied = limiter.check('10.0.0.1', 4000);
		expect(denied.allowed).toBe(false);
		expect(denied.retryAfterSeconds).toBe(57);
		expect(limiter.check('10.0.0.2', 4000).allowed).toBe(true);
		expect(limiter.check('10.0.0.1', 62_000).allowed).toBe(true);
	});

	it('requires exact-length HMAC signatures and verifies Ed25519 release signatures', () => {
		const release = {
			version: '1.0.0',
			protocolVersion: 'v1' as const,
			architecture: 'x86_64' as const,
			sha256: 'a'.repeat(64),
			releaseTag: 'v1.0.0',
		};
		const payload = `syscraft-agent-release-v1\n${release.releaseTag}\n${release.version}\n${release.protocolVersion}\n${release.architecture}\n${release.sha256}`;
		const hmacKey = 'secret-signing-key-at-least-32-characters';
		const hmacSig = createHmac('sha256', hmacKey).update(payload).digest('hex');

		expect(
			verifySignedAgentRelease(
				{ ...release, signature: hmacSig },
				{ SYSCRAFT_AGENT_RELEASE_SIGNING_KEY: hmacKey },
			).version,
		).toBe('1.0.0');

		// Padded 128-hex signature must NEVER pass HMAC verification via slice(0, 64).
		expect(() =>
			verifySignedAgentRelease(
				{ ...release, signature: hmacSig + '0'.repeat(64) },
				{ SYSCRAFT_AGENT_RELEASE_SIGNING_KEY: hmacKey },
			),
		).toThrow();

		const { publicKey, privateKey } = generateKeyPairSync('ed25519');
		const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
		const edSig = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('hex');

		expect(
			verifySignedAgentRelease(
				{ ...release, signature: edSig },
				{ SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY: pubPem },
			).releaseTag,
		).toBe('v1.0.0');

		expect(() =>
			verifySignedAgentRelease(
				{ ...release, sha256: 'b'.repeat(64), signature: edSig },
				{ SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY: pubPem },
			),
		).toThrow();
	});

	it('generates a deterministic CycloneDX 1.5 SBOM from bun.lock and Cargo.lock', () => {
		const rootDir = resolve(import.meta.dirname, '../../../../..');
		const first = generateSbom(rootDir);
		const second = generateSbom(rootDir);
		expect(first.bomFormat).toBe('CycloneDX');
		expect(first.specVersion).toBe('1.5');
		expect(first).toEqual(second);
		expect(first.components.some((c) => c.purl.startsWith('pkg:npm/'))).toBe(true);
		expect(first.components.some((c) => c.purl.startsWith('pkg:cargo/'))).toBe(true);
	});

	it('ignores untrusted x-real-ip spoofing in agentRateLimit when SYSCRAFT_TRUST_PROXY is unset', () => {
		const previousTrustProxy = process.env.SYSCRAFT_TRUST_PROXY;
		delete process.env.SYSCRAFT_TRUST_PROXY;
		try {
			const agentId = `agent-spoof-${crypto.randomUUID().slice(0, 8)}`;
			for (let i = 0; i < 10; i++) {
				const res = agentRateLimit(
					'enroll',
					new Headers({
						'x-syscraft-agent-id': agentId,
						'x-real-ip': `198.51.100.${i}`,
					}),
				);
				expect(res.allowed).toBe(true);
			}
			// 11th request with a different spoofed x-real-ip still hits the same agentId bucket.
			const blocked = agentRateLimit(
				'enroll',
				new Headers({
					'x-syscraft-agent-id': agentId,
					'x-real-ip': '203.0.113.99',
				}),
			);
			expect(blocked.allowed).toBe(false);
		} finally {
			if (previousTrustProxy === undefined) delete process.env.SYSCRAFT_TRUST_PROXY;
			else process.env.SYSCRAFT_TRUST_PROXY = previousTrustProxy;
		}
	});

	it('rejects oversized payloads before reading and maps malformed JSON to validation_error', async () => {
		const oversized = new Request('http://127.0.0.1/api/agent/enroll', {
			method: 'POST',
			headers: { 'content-length': '99999' },
			body: '{}',
		});
		await expect(readBoundedText(oversized, 1024, 'req-1')).rejects.toMatchObject({
			code: 'validation_error',
		});
		expect(() => parseJsonBody('{not-json', 'req-2')).toThrow('validation error');
	});
});
