import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	isPrerelease,
	parseSemver,
	SYSCRAFT_CHANNEL,
	SYSCRAFT_COMPATIBILITY,
	SYSCRAFT_VERSION,
} from '../../packages/api-contract/src/version';

const root = resolve(import.meta.dirname, '../..');

function readJson(relPath: string): Record<string, unknown> {
	return JSON.parse(readFileSync(resolve(root, relPath), 'utf8')) as Record<string, unknown>;
}

const versionMeta = readJson('version.json');
const rootPkg = readJson('package.json');
const consolePkg = readJson('apps/console/package.json');
const contractPkg = readJson('packages/api-contract/package.json');
const cargoToml = readFileSync(resolve(root, 'Cargo.toml'), 'utf8');
const cargoVersionMatch = cargoToml.match(
	/\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m,
);

const errors: string[] = [];
const expected = versionMeta.version;
if (typeof expected !== 'string' || !parseSemver(expected)) {
	errors.push(`Invalid version.json version: ${String(expected)}`);
}
if (rootPkg.version !== expected) {
	errors.push(`package.json version (${String(rootPkg.version)}) != ${String(expected)}`);
}
if (consolePkg.version !== expected) {
	errors.push(
		`apps/console/package.json version (${String(consolePkg.version)}) != ${String(expected)}`,
	);
}
if (contractPkg.version !== expected) {
	errors.push(
		`packages/api-contract/package.json version (${String(contractPkg.version)}) != ${String(expected)}`,
	);
}
if (!cargoVersionMatch || cargoVersionMatch[1] !== expected) {
	errors.push(`Cargo.toml workspace version (${cargoVersionMatch?.[1]}) != ${String(expected)}`);
}
if (SYSCRAFT_VERSION !== expected) {
	errors.push(`SYSCRAFT_VERSION (${SYSCRAFT_VERSION}) != ${String(expected)}`);
}

if (typeof expected === 'string') {
	const expectedChannel = isPrerelease(expected) ? 'prerelease' : 'stable';
	if (SYSCRAFT_CHANNEL !== expectedChannel) {
		errors.push(
			`version.json channel (${SYSCRAFT_CHANNEL}) must be ${expectedChannel} for ${expected}`,
		);
	}
}

const tagArgIndex = process.argv.indexOf('--tag');
if (tagArgIndex !== -1) {
	const tag = process.argv[tagArgIndex + 1] ?? '';
	const normalized = tag.replace(/^v/, '');
	if (!tag.startsWith('v') || normalized !== expected) {
		errors.push(`Release tag (${tag}) must match v${String(expected)}`);
	}
}

if (errors.length > 0) {
	for (const err of errors) process.stderr.write(`ERROR: ${err}\n`);
	process.exit(1);
}

process.stdout.write(
	`${JSON.stringify({
		version: SYSCRAFT_VERSION,
		channel: SYSCRAFT_CHANNEL,
		protocolVersion: SYSCRAFT_COMPATIBILITY.protocolVersion,
		protocolNumber: SYSCRAFT_COMPATIBILITY.protocolNumber,
		minAgentVersion: SYSCRAFT_COMPATIBILITY.minAgentVersion,
		databaseSchemaVersion: SYSCRAFT_COMPATIBILITY.databaseSchemaVersion,
	})}\n`,
);
