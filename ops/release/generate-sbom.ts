import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface SbomComponent {
	type: 'application' | 'library';
	name: string;
	version: string;
	purl: string;
	hashes?: Array<{ alg: string; content: string }>;
}

export interface CycloneDxSbom {
	bomFormat: 'CycloneDX';
	specVersion: '1.5';
	serialNumber: string;
	version: number;
	metadata: {
		component: SbomComponent;
	};
	components: SbomComponent[];
}

function stripTrailingJsonCommas(input: string): string {
	let out = '';
	let inString = false;
	let escaped = false;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (inString) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === ',') {
			let j = i + 1;
			while (j < input.length && /\s/.test(input[j]!)) j++;
			if (input[j] === '}' || input[j] === ']') {
				continue;
			}
		}
		out += ch;
	}
	return out;
}

export function parseBunLockComponents(lockRaw: string): SbomComponent[] {
	const parsed = JSON.parse(stripTrailingJsonCommas(lockRaw)) as {
		packages?: Record<string, unknown[]>;
	};
	const components: SbomComponent[] = [];
	const seen = new Set<string>();
	for (const entry of Object.values(parsed.packages ?? {})) {
		if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
		const spec = entry[0];
		const at = spec.lastIndexOf('@');
		if (at <= 0) continue;
		const name = spec.slice(0, at);
		const version = spec.slice(at + 1);
		if (!name || !version || version.startsWith('workspace:')) continue;
		const key = `npm:${name}@${version}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const purlName = name.startsWith('@') ? `%40${name.slice(1)}` : name;
		const integrity = typeof entry[3] === 'string' ? entry[3] : undefined;
		components.push({
			type: 'library',
			name,
			version,
			purl: `pkg:npm/${purlName}@${version}`,
			...(integrity?.startsWith('sha512-')
				? {
						hashes: [
							{
								alg: 'SHA-512',
								content: Buffer.from(
									integrity.slice('sha512-'.length),
									'base64',
								).toString('hex'),
							},
						],
					}
				: {}),
		});
	}
	return components;
}

export function parseCargoLockComponents(lockRaw: string): SbomComponent[] {
	const components: SbomComponent[] = [];
	const seen = new Set<string>();
	const blocks = lockRaw.split('[[package]]').slice(1);
	for (const block of blocks) {
		const name = block.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
		const version = block.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
		const checksum = block.match(/^checksum\s*=\s*"([a-f0-9]{64})"/m)?.[1];
		if (!name || !version) continue;
		const key = `cargo:${name}@${version}`;
		if (seen.has(key)) continue;
		seen.add(key);
		components.push({
			type: 'library',
			name,
			version,
			purl: `pkg:cargo/${name}@${version}`,
			...(checksum ? { hashes: [{ alg: 'SHA-256', content: checksum }] } : {}),
		});
	}
	return components;
}

export function generateSbom(rootDir: string): CycloneDxSbom {
	const versionMeta = JSON.parse(readFileSync(resolve(rootDir, 'version.json'), 'utf8')) as {
		version: string;
	};
	const bunLock = readFileSync(resolve(rootDir, 'bun.lock'), 'utf8');
	const cargoLock = readFileSync(resolve(rootDir, 'Cargo.lock'), 'utf8');
	const components = [
		...parseBunLockComponents(bunLock),
		...parseCargoLockComponents(cargoLock),
	].sort((a, b) => a.purl.localeCompare(b.purl));

	const digest = createHash('sha256')
		.update(versionMeta.version)
		.update('\n')
		.update(components.map((c) => c.purl).join('\n'))
		.digest('hex');

	return {
		bomFormat: 'CycloneDX',
		specVersion: '1.5',
		serialNumber: `urn:uuid:${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`,
		version: 1,
		metadata: {
			component: {
				type: 'application',
				name: 'syscraft',
				version: versionMeta.version,
				purl: `pkg:generic/syscraft@${versionMeta.version}`,
			},
		},
		components,
	};
}

if (import.meta.main) {
	const rootDir = resolve(import.meta.dirname, '../..');
	const sbom = generateSbom(rootDir);
	const outputIdx = process.argv.indexOf('--output');
	if (outputIdx !== -1 && process.argv[outputIdx + 1]) {
		const outPath = resolve(process.cwd(), process.argv[outputIdx + 1]!);
		mkdirSync(dirname(outPath), { recursive: true });
		writeFileSync(outPath, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8');
	}
	if (process.argv.includes('--check')) {
		if (sbom.components.length < 50) {
			throw new Error(`Expected >= 50 SBOM components, got ${sbom.components.length}`);
		}
		process.stdout.write(
			`${JSON.stringify({ ok: true, version: sbom.metadata.component.version, components: sbom.components.length })}\n`,
		);
	} else if (outputIdx === -1) {
		process.stdout.write(`${JSON.stringify(sbom, null, 2)}\n`);
	}
}
