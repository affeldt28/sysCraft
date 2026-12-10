import versionMeta from '../../../version.json';

export const SYSCRAFT_VERSION = versionMeta.version;
export const SYSCRAFT_CHANNEL = versionMeta.channel as 'stable' | 'prerelease';

export const SYSCRAFT_COMPATIBILITY = {
	version: versionMeta.version,
	channel: versionMeta.channel as 'stable' | 'prerelease',
	protocolVersion: versionMeta.protocolVersion,
	protocolNumber: versionMeta.protocolNumber,
	minAgentVersion: versionMeta.minAgentVersion,
	databaseSchemaVersion: versionMeta.databaseSchemaVersion,
	backupRepositoryFormat: versionMeta.backupRepositoryFormat,
	backupManifestFormat: versionMeta.backupManifestFormat,
	configFormat: versionMeta.configFormat,
} as const;

export interface ParsedSemver {
	major: number;
	minor: number;
	patch: number;
	prerelease: string[];
}

const SEMVER_PATTERN =
	/^v?(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseSemver(raw: string): ParsedSemver | null {
	const match = raw.trim().match(SEMVER_PATTERN);
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ? match[4].split('.') : [],
	};
}

export function isPrerelease(version: string): boolean {
	const parsed = parseSemver(version);
	return parsed ? parsed.prerelease.length > 0 : false;
}

export function compareSemver(leftRaw: string, rightRaw: string): number {
	const left = parseSemver(leftRaw);
	const right = parseSemver(rightRaw);
	if (!left || !right) {
		throw new Error(`Invalid semantic version comparison: ${leftRaw} vs ${rightRaw}`);
	}
	if (left.major !== right.major) return left.major > right.major ? 1 : -1;
	if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
	if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;

	if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
	if (left.prerelease.length === 0) return 1;
	if (right.prerelease.length === 0) return -1;

	const len = Math.max(left.prerelease.length, right.prerelease.length);
	for (let i = 0; i < len; i++) {
		const a = left.prerelease[i];
		const b = right.prerelease[i];
		if (a === undefined) return -1;
		if (b === undefined) return 1;
		if (a === b) continue;
		const aNum = /^\d+$/.test(a);
		const bNum = /^\d+$/.test(b);
		if (aNum && bNum) return Number(a) > Number(b) ? 1 : -1;
		if (aNum !== bNum) return aNum ? -1 : 1;
		return a > b ? 1 : -1;
	}
	return 0;
}

export function checkAgentCompatibility(
	protocolVersion: string | null | undefined,
	agentVersion: string | null | undefined,
): { compatible: boolean; reason?: string } {
	if (protocolVersion !== SYSCRAFT_COMPATIBILITY.protocolVersion) {
		return {
			compatible: false,
			reason: `Unsupported agent protocol ${protocolVersion ?? 'unknown'}; control plane requires ${SYSCRAFT_COMPATIBILITY.protocolVersion}`,
		};
	}
	if (!agentVersion) {
		return { compatible: false, reason: 'Agent version is missing' };
	}
	const parsed = parseSemver(agentVersion);
	if (!parsed) {
		return { compatible: false, reason: `Malformed agent version: ${agentVersion}` };
	}
	if (compareSemver(agentVersion, SYSCRAFT_COMPATIBILITY.minAgentVersion) < 0) {
		return {
			compatible: false,
			reason: `Agent version ${agentVersion} is below minimum supported ${SYSCRAFT_COMPATIBILITY.minAgentVersion}`,
		};
	}
	return { compatible: true };
}
