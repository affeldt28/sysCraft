import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-start/server-only', () => ({}));

import { SYSCRAFT_VERSION } from '@syscraft/api-contract';
import { verifySignedRelease, writeSignedRelease } from '../../../../../ops/release/sign-release';
import { verifySignedAgentRelease } from './fleet';

describe('release manifest and artifact signing', () => {
	it('generates SHA256SUMS, release-manifest.json, and Ed25519/HMAC signatures and detects tampering', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'syscraft-sign-release-'));
		try {
			const tarball = `syscraft-agent-v${SYSCRAFT_VERSION}-linux-x86_64.tar.gz`;
			await writeFile(join(dir, tarball), Buffer.from('fixture-agent-archive-bytes'));
			await writeFile(join(dir, 'sbom.cdx.json'), Buffer.from('{"bomFormat":"CycloneDX"}'));

			const { publicKey, privateKey } = generateKeyPairSync('ed25519');
			const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
			const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
			const hmacKey = 'release-hmac-signing-key-at-least-32-bytes';

			const written = await writeSignedRelease({
				dir,
				tag: `v${SYSCRAFT_VERSION}`,
				gitSha: 'deadbeef1234',
				privateKeyPem: privPem,
				hmacKey,
			});

			expect(written.signaturePath).toBe(join(dir, 'SHA256SUMS.sig'));
			expect(written.manifest.artifacts).toHaveLength(2);

			const agentEntry = written.manifest.artifacts.find((a) => a.filename === tarball)!;
			expect(agentEntry.architecture).toBe('x86_64');
			expect(agentEntry.ed25519Signature).toBeTruthy();

			// Compatibility check: control plane fleet verifier accepts the generated Ed25519 & HMAC signatures.
			const verifiedEd = verifySignedAgentRelease(
				{
					version: SYSCRAFT_VERSION,
					protocolVersion: 'v1',
					architecture: 'x86_64',
					sha256: agentEntry.sha256,
					signature: agentEntry.ed25519Signature!,
					releaseTag: `v${SYSCRAFT_VERSION}`,
				},
				{ SYSCRAFT_AGENT_RELEASE_PUBLIC_KEY: pubPem },
			);
			expect(verifiedEd.releaseTag).toBe(`v${SYSCRAFT_VERSION}`);

			const verifiedHmac = verifySignedAgentRelease(
				{
					version: SYSCRAFT_VERSION,
					protocolVersion: 'v1',
					architecture: 'x86_64',
					sha256: agentEntry.sha256,
					signature: agentEntry.hmacSha256Signature!,
					releaseTag: `v${SYSCRAFT_VERSION}`,
				},
				{ SYSCRAFT_AGENT_RELEASE_SIGNING_KEY: hmacKey },
			);
			expect(verifiedHmac.version).toBe(SYSCRAFT_VERSION);

			const verified = await verifySignedRelease({
				dir,
				publicKeyPem: pubPem,
				hmacKey,
				requireSignature: true,
			});
			expect(verified.ok).toBe(true);

			// Tampering with the artifact fails checksum and signature checks.
			await writeFile(join(dir, tarball), Buffer.from('tampered-bytes'));
			const tampered = await verifySignedRelease({
				dir,
				publicKeyPem: pubPem,
				hmacKey,
				requireSignature: true,
			});
			expect(tampered.ok).toBe(false);
			expect(tampered.errors.some((e) => e.includes('SHA-256 verification failed'))).toBe(
				true,
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
