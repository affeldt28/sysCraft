import { readFile } from 'node:fs/promises';

const repository = 'affeldt28/syscraft';
const interval = 6 * 60 * 60 * 1000;
const stableTag = /^v?(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;

type Release = { tag: string; installedRef: string; url: string };

export async function installedRef() {
	try {
		return (await readFile('/workspace/source-ref', 'utf8')).trim();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
		throw error;
	}
}

function isNewer(candidate: RegExpMatchArray, current: RegExpMatchArray) {
	for (const part of [1, 2, 3]) {
		const delta = Number(candidate[part]) - Number(current[part]);
		if (delta !== 0) return delta > 0;
	}
	return false;
}

export async function checkRelease(ref: string): Promise<Release | null> {
	const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
		headers: { accept: 'application/vnd.github+json', 'user-agent': 'SysCraft' },
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 404) return null;
	if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
	const release = (await response.json()) as {
		draft?: boolean;
		prerelease?: boolean;
		tag_name?: string;
	};
	const tag = release.tag_name;
	if (typeof tag !== 'string' || tag.trim() !== tag || release.draft || release.prerelease)
		return null;
	const candidate = tag.match(stableTag);
	if (!candidate) return null;
	const current = ref.replace(/^refs\/tags\//, '').match(stableTag);
	if (current && !isNewer(candidate, current)) return null;
	return { tag, installedRef: ref, url: `https://github.com/${repository}/releases/tag/${tag}` };
}

const globals = globalThis as typeof globalThis & {
	__sysCraftReleaseChecksStarted?: boolean;
	__sysCraftAvailableRelease?: Release | null;
};

export function availableRelease() {
	return globals.__sysCraftAvailableRelease ?? null;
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
					process.stderr.write(`SysCraft release check failed: ${error}\n`);
				}
			};
			setInterval(() => void check(), interval).unref();
			return check();
		})
		.catch((error) =>
			process.stderr.write(`Could not read the installed SysCraft release: ${error}\n`),
		);
}
