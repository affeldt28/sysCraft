import {
	createHash,
	createHmac,
	createPrivateKey,
	createPublicKey,
	sign,
	timingSafeEqual,
	verify,
} from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
	isPrerelease,
	parseSemver,
	SYSCRAFT_CHANNEL,
	SYSCRAFT_COMPATIBILITY,
	SYSCRAFT_VERSION,
} from '../../packages/api-contract/src/version';

export interface ReleaseArtifactEntry {
	filename: string;
	kind: 'agent-binary' | 'agent-archive' | 'sbom' | 'script' | 'artifact';
	architecture?: 'x86_64' | 'aarch64';
	sha256: string;
	sizeBytes: number;
	ed25519Signature?: string;
	hmacSha256Signature?: string;
}

export interface ReleaseManifest {
	manifestVersion: 1;
	product: 'SysCraft';
	version: string;
	releaseTag: string;
	channel: 'stable' | 'prerelease';
	gitSha: string;
	compatibility: typeof SYSCRAFT_COMPATIBILITY;
	artifacts: ReleaseArtifactEntry[];
	signatures?: {
		manifestEd25519?: string;
		manifestHmacSha256?: string;
		sha256sumsEd25519File?: string;
	};
}

const SKIP_FILES = new Set(['SHA256SUMS', 'SHA256SUMS.sig', 'release-manifest.json']);

function inferArtifactMetadata(filename: string): {
	kind: ReleaseArtifactEntry['kind'];
	architecture?: 'x86_64' | 'aarch64';
} {
	const architecture = /(?:x86_64|amd64)/.test(filename)
		? 'x86_64'
		: /(?:aarch64|arm64)/.test(filename)
			? 'aarch64'
			: undefined;
	if (filename.endsWith('.tar.gz') && filename.includes('syscraft-agent')) {
		return { kind: 'agent-archive', architecture };
	}
	if (filename.includes('syscraft-agent') && !filename.endsWith('.sha256')) {
		return { kind: 'agent-binary', architecture };
	}
	if (filename.includes('sbom') && filename.endsWith('.json')) {
		return { kind: 'sbom' };
	}
	if (filename.endsWith('.sh')) {
		return { kind: 'script' };
	}
	return { kind: 'artifact', architecture };
}

export function agentReleasePayload(params: {
	releaseTag: string;
	version: string;
	protocolVersion: string;
	architecture: 'x86_64' | 'aarch64';
	sha256: string;
}): string {
	return `syscraft-agent-release-v1\n${params.releaseTag}\n${params.version}\n${params.protocolVersion}\n${params.architecture}\n${params.sha256}`;
}

export function canonicalManifestPayload(manifest: ReleaseManifest): string {
	const { signatures: _ignored, ...unsigned } = manifest;
	return JSON.stringify(unsigned);
}

function resolveKeyInput(raw?: string): string | undefined {
	if (!raw) return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (!trimmed.includes('-----BEGIN ') && existsSync(trimmed)) {
		return readFileSync(trimmed, 'utf8').trim();
	}
	return trimmed;
}

export async function buildReleaseManifest(options: {
	dir: string;
	tag?: string;
	channel?: 'stable' | 'prerelease';
	gitSha?: string;
	privateKeyPem?: string;
	hmacKey?: string;
}): Promise<{ manifest: ReleaseManifest; sha256sums: string; sha256sumsSig?: Buffer }> {
	const dir = resolve(options.dir);
	const releaseTag = (options.tag ?? `v${SYSCRAFT_VERSION}`).trim();
	const normalizedVersion = releaseTag.replace(/^v/, '');
	if (!releaseTag.startsWith('v') || !parseSemver(normalizedVersion)) {
		throw new Error(`Invalid release tag: ${releaseTag}`);
	}
	if (normalizedVersion !== SYSCRAFT_VERSION) {
		throw new Error(
			`Release tag ${releaseTag} does not match workspace version ${SYSCRAFT_VERSION}`,
		);
	}
	const inferredChannel = isPrerelease(SYSCRAFT_VERSION) ? 'prerelease' : 'stable';
	const channel = options.channel ?? SYSCRAFT_CHANNEL;
	if (channel !== inferredChannel) {
		throw new Error(
			`Channel ${channel} does not match semver ${SYSCRAFT_VERSION} (${inferredChannel})`,
		);
	}

	const entries = (await readdir(dir))
		.filter(
			(name) => !SKIP_FILES.has(name) && !name.endsWith('.sig') && !name.endsWith('.sha256'),
		)
		.sort((a, b) => a.localeCompare(b));

	const privatePem = resolveKeyInput(options.privateKeyPem);
	const privateKey = privatePem ? createPrivateKey(privatePem) : undefined;
	const hmacKey = options.hmacKey?.trim() || undefined;

	const artifacts: ReleaseArtifactEntry[] = [];
	const sumLines: string[] = [];

	for (const filename of entries) {
		const fullPath = join(dir, filename);
		if (!statSync(fullPath).isFile()) continue;
		const bytes = await readFile(fullPath);
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		const meta = inferArtifactMetadata(filename);
		const entry: ReleaseArtifactEntry = {
			filename,
			kind: meta.kind,
			...(meta.architecture ? { architecture: meta.architecture } : {}),
			sha256,
			sizeBytes: bytes.length,
		};
		const signPayload = meta.architecture
			? agentReleasePayload({
					releaseTag,
					version: SYSCRAFT_VERSION,
					protocolVersion: SYSCRAFT_COMPATIBILITY.protocolVersion,
					architecture: meta.architecture,
					sha256,
				})
			: `${releaseTag}\n${filename}\n${sha256}`;

		if (privateKey) {
			entry.ed25519Signature = sign(
				null,
				Buffer.from(signPayload, 'utf8'),
				privateKey,
			).toString('hex');
		}
		if (hmacKey) {
			entry.hmacSha256Signature = createHmac('sha256', hmacKey)
				.update(signPayload)
				.digest('hex');
		}
		artifacts.push(entry);
		sumLines.push(`${sha256}  ${basename(filename)}`);
	}

	if (artifacts.length === 0) {
		throw new Error(`No release artifacts found in ${dir}`);
	}

	const sha256sums = `${sumLines.join('\n')}\n`;
	const manifest: ReleaseManifest = {
		manifestVersion: 1,
		product: 'SysCraft',
		version: SYSCRAFT_VERSION,
		releaseTag,
		channel,
		gitSha: options.gitSha?.trim() || 'unknown',
		compatibility: { ...SYSCRAFT_COMPATIBILITY },
		artifacts,
	};

	const canonical = Buffer.from(canonicalManifestPayload(manifest), 'utf8');
	let sha256sumsSig: Buffer | undefined;
	const signatures: ReleaseManifest['signatures'] = {};

	if (privateKey) {
		sha256sumsSig = sign(null, Buffer.from(sha256sums, 'utf8'), privateKey);
		signatures.manifestEd25519 = sign(null, canonical, privateKey).toString('hex');
		signatures.sha256sumsEd25519File = 'SHA256SUMS.sig';
	}
	if (hmacKey) {
		signatures.manifestHmacSha256 = createHmac('sha256', hmacKey)
			.update(canonical)
			.digest('hex');
	}
	if (Object.keys(signatures).length > 0) {
		manifest.signatures = signatures;
	}

	return { manifest, sha256sums, sha256sumsSig };
}

export async function writeSignedRelease(options: {
	dir: string;
	tag?: string;
	channel?: 'stable' | 'prerelease';
	gitSha?: string;
	privateKeyPem?: string;
	hmacKey?: string;
}): Promise<{
	manifestPath: string;
	checksumsPath: string;
	signaturePath?: string;
	manifest: ReleaseManifest;
}> {
	const dir = resolve(options.dir);
	const built = await buildReleaseManifest(options);
	const checksumsPath = join(dir, 'SHA256SUMS');
	const manifestPath = join(dir, 'release-manifest.json');
	await writeFile(checksumsPath, built.sha256sums, 'utf8');
	await writeFile(manifestPath, `${JSON.stringify(built.manifest, null, 2)}\n`, 'utf8');
	let signaturePath: string | undefined;
	if (built.sha256sumsSig) {
		signaturePath = join(dir, 'SHA256SUMS.sig');
		await writeFile(signaturePath, built.sha256sumsSig);
	}
	return {
		manifestPath,
		checksumsPath,
		signaturePath,
		manifest: built.manifest,
	};
}

export async function verifySignedRelease(options: {
	dir: string;
	publicKeyPem?: string;
	hmacKey?: string;
	requireSignature?: boolean;
}): Promise<{ ok: boolean; errors: string[]; manifest: ReleaseManifest }> {
	const dir = resolve(options.dir);
	const errors: string[] = [];
	const checksumsRaw = await readFile(join(dir, 'SHA256SUMS'), 'utf8');
	const manifest = JSON.parse(
		await readFile(join(dir, 'release-manifest.json'), 'utf8'),
	) as ReleaseManifest;

	const sumMap = new Map<string, string>();
	for (const line of checksumsRaw.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const match = line.match(/^([a-f0-9]{64}) {2}(.+)$/);
		if (!match) {
			errors.push(`Malformed SHA256SUMS line: ${line}`);
			continue;
		}
		sumMap.set(match[2]!, match[1]!);
	}

	for (const artifact of manifest.artifacts) {
		const expectedSum = sumMap.get(artifact.filename);
		if (!expectedSum || expectedSum !== artifact.sha256) {
			errors.push(`Checksum entry mismatch for ${artifact.filename}`);
			continue;
		}
		const targetPath = join(dir, artifact.filename);
		if (!existsSync(targetPath)) {
			errors.push(`Missing artifact file: ${artifact.filename}`);
			continue;
		}
		const bytes = await readFile(targetPath);
		const actual = createHash('sha256').update(bytes).digest('hex');
		if (actual !== artifact.sha256) {
			errors.push(`SHA-256 verification failed for ${artifact.filename}`);
		}
	}

	const pubPem = resolveKeyInput(options.publicKeyPem);
	const hmacKey = options.hmacKey?.trim() || undefined;
	const sigFile = join(dir, 'SHA256SUMS.sig');
	const canonical = Buffer.from(canonicalManifestPayload(manifest), 'utf8');

	if (options.requireSignature && !pubPem && !hmacKey) {
		errors.push('Signature verification requested but no public or HMAC key was provided');
	}

	if (pubPem) {
		const publicKey = createPublicKey(pubPem);
		if (!existsSync(sigFile)) {
			errors.push('Missing SHA256SUMS.sig');
		} else {
			const sigBytes = await readFile(sigFile);
			if (!verify(null, Buffer.from(checksumsRaw, 'utf8'), publicKey, sigBytes)) {
				errors.push('SHA256SUMS.sig Ed25519 signature verification failed');
			}
		}
		const manifestSig = manifest.signatures?.manifestEd25519;
		if (!manifestSig || !verify(null, canonical, publicKey, Buffer.from(manifestSig, 'hex'))) {
			errors.push('Manifest Ed25519 signature verification failed');
		}
		for (const artifact of manifest.artifacts) {
			if (!artifact.ed25519Signature) {
				errors.push(`Missing Ed25519 signature on ${artifact.filename}`);
				continue;
			}
			const payload = artifact.architecture
				? agentReleasePayload({
						releaseTag: manifest.releaseTag,
						version: manifest.version,
						protocolVersion: manifest.compatibility.protocolVersion,
						architecture: artifact.architecture,
						sha256: artifact.sha256,
					})
				: `${manifest.releaseTag}\n${artifact.filename}\n${artifact.sha256}`;
			if (
				!verify(
					null,
					Buffer.from(payload, 'utf8'),
					publicKey,
					Buffer.from(artifact.ed25519Signature, 'hex'),
				)
			) {
				errors.push(`Ed25519 signature invalid for ${artifact.filename}`);
			}
		}
	}

	if (hmacKey) {
		const expectedManifestHmac = createHmac('sha256', hmacKey).update(canonical).digest();
		const supplied = manifest.signatures?.manifestHmacSha256;
		if (!supplied || supplied.length !== 64) {
			errors.push('Manifest HMAC-SHA256 missing or invalid length');
		} else {
			const suppliedBuf = Buffer.from(supplied, 'hex');
			if (
				suppliedBuf.length !== expectedManifestHmac.length ||
				!timingSafeEqual(suppliedBuf, expectedManifestHmac)
			) {
				errors.push('Manifest HMAC-SHA256 signature verification failed');
			}
		}
	}

	return { ok: errors.length === 0, errors, manifest };
}

function readFlag(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	if (index === -1) return undefined;
	return process.argv[index + 1];
}

if (import.meta.main) {
	const dir = readFlag('--dir') ?? '.';
	const isVerify = process.argv.includes('--verify');
	if (isVerify) {
		const result = await verifySignedRelease({
			dir,
			publicKeyPem:
				readFlag('--public-key') ?? process.env.SYSCRAFT_RELEASE_SIGNING_PUBLIC_KEY,
			hmacKey: process.env.SYSCRAFT_AGENT_RELEASE_SIGNING_KEY,
			requireSignature: process.argv.includes('--require-signature'),
		});
		if (!result.ok) {
			for (const err of result.errors) process.stderr.write(`ERROR: ${err}\n`);
			process.exit(1);
		}
		process.stdout.write(
			`${JSON.stringify({ ok: true, releaseTag: result.manifest.releaseTag, artifacts: result.manifest.artifacts.length })}\n`,
		);
	} else {
		const tag = readFlag('--tag');
		const channelArg = readFlag('--channel') as 'stable' | 'prerelease' | undefined;
		const gitSha = readFlag('--git-sha') ?? process.env.GITHUB_SHA ?? 'unknown';
		const out = await writeSignedRelease({
			dir,
			tag,
			channel: channelArg,
			gitSha,
			privateKeyPem:
				readFlag('--private-key') ?? process.env.SYSCRAFT_RELEASE_SIGNING_PRIVATE_KEY,
			hmacKey: process.env.SYSCRAFT_AGENT_RELEASE_SIGNING_KEY,
		});
		process.stdout.write(
			`${JSON.stringify({
				ok: true,
				releaseTag: out.manifest.releaseTag,
				channel: out.manifest.channel,
				artifacts: out.manifest.artifacts.length,
				signedEd25519: Boolean(out.signaturePath),
			})}\n`,
		);
	}
}
