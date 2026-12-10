import { readFile } from 'node:fs/promises';
import { logEvent } from '../../apps/console/src/lib/server/logger';
import { compareSemver, isPrerelease, parseSemver } from '../../packages/api-contract/src/version';

const repository = 'affeldt28/syscraft';
const interval = 6 * 60 * 60 * 1000;

export type ReleaseChannel = 'stable' | 'prerelease';
export type Release = {
	tag: string;
	installedRef: string;
	url: string;
	channel: ReleaseChannel;
};

export function configuredReleaseChannel(
	env: Record<string, string | undefined> = process.env,
): ReleaseChannel {
	return env.SYSCRAFT_RELEASE_CHANNEL === 'prerelease' ? 'prerelease' : 'stable';
}

export async function installedRef() {
	try {
		return (await readFile('/workspace/source-ref', 'utf8')).trim();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
		throw error;
	}
}

type GitHubReleaseEntry = {
	draft?: boolean;
	prerelease?: boolean;
	tag_name?: string;
};

export async function checkRelease(
	ref: string,
	channel: ReleaseChannel = configuredReleaseChannel(),
): Promise<Release | null> {
	const endpoint =
		channel === 'prerelease'
			? `https://api.github.com/repos/${repository}/releases?per_page=10`
			: `https://api.github.com/repos/${repository}/releases/latest`;
	const response = await fetch(endpoint, {
		headers: { accept: 'application/vnd.github+json', 'user-agent': 'SysCraft' },
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
	const payload = (await response.json()) as GitHubReleaseEntry | GitHubReleaseEntry[];
	const entries = Array.isArray(payload) ? payload : [payload];

	const currentRaw = ref.replace(/^refs\/tags\//, '');
	const currentParsed = parseSemver(currentRaw);

	let best: { tag: string; channel: ReleaseChannel } | null = null;
	for (const release of entries) {
		const tag = release.tag_name;
		if (typeof tag !== 'string' || tag.trim() !== tag || release.draft) continue;
		const parsed = parseSemver(tag);
		if (!parsed) continue;
		const tagIsPrerelease = Boolean(release.prerelease) || isPrerelease(tag);
		if (channel === 'stable' && tagIsPrerelease) continue;
		if (currentParsed && compareSemver(tag, currentRaw) <= 0) continue;
		if (!best || compareSemver(tag, best.tag) > 0) {
			best = { tag, channel: tagIsPrerelease ? 'prerelease' : 'stable' };
		}
	}

	if (!best) return null;
	return {
		tag: best.tag,
		installedRef: ref,
		url: `https://github.com/${repository}/releases/tag/${best.tag}`,
		channel: best.channel,
	};
}

const globals = globalThis as typeof globalThis & {
	__sysCraftReleaseChecksStarted?: boolean;
	__sysCraftReleaseChecksTimer?: ReturnType<typeof setInterval>;
	__sysCraftAvailableRelease?: Release | null;
};

export function availableRelease() {
	return globals.__sysCraftAvailableRelease ?? null;
}

export function stopReleaseChecks() {
	if (globals.__sysCraftReleaseChecksTimer) {
		clearInterval(globals.__sysCraftReleaseChecksTimer);
		delete globals.__sysCraftReleaseChecksTimer;
	}
	globals.__sysCraftReleaseChecksStarted = false;
}

export function startReleaseChecks() {
	if (globals.__sysCraftReleaseChecksStarted) return;
	globals.__sysCraftReleaseChecksStarted = true;
	void installedRef()
		.then((ref) => {
			if (!ref) return;
			const check = async () => {
				try {
					globals.__sysCraftAvailableRelease = await checkRelease(ref);
				} catch (error) {
					logEvent('warn', 'syscraft-release', 'release_check_failed', { error });
				}
			};
			globals.__sysCraftReleaseChecksTimer = setInterval(() => void check(), interval);
			globals.__sysCraftReleaseChecksTimer.unref();
			return check();
		})
		.catch((error) =>
			logEvent('warn', 'syscraft-release', 'installed_ref_read_failed', { error }),
		);
}
