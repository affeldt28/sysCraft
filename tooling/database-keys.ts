const KEY_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const KEY_HEX_RE = /^[a-f0-9]{64}$/;

// Shared by private development/deployment configuration generation; never reads database metadata.
export function parseDatabaseKeyRing(source: Record<string, string | undefined>): {
	id: string;
	previous: Record<string, string>;
} {
	const id = source.SYSCRAFT_DATABASE_KEY_ID ?? 'primary-v1';
	if (!KEY_ID_RE.test(id)) throw Error('Invalid database encryption key id');
	const rawPrevious: unknown = JSON.parse(source.SYSCRAFT_DATABASE_PREVIOUS_KEYS ?? '{}');
	if (!rawPrevious || typeof rawPrevious !== 'object' || Array.isArray(rawPrevious)) {
		throw Error('Invalid database previous key map');
	}
	const entries = Object.entries(rawPrevious);
	if (
		entries.length > 4 ||
		Object.hasOwn(rawPrevious, id) ||
		entries.some(
			([key, value]) =>
				!KEY_ID_RE.test(key) || typeof value !== 'string' || !KEY_HEX_RE.test(value),
		)
	) {
		throw Error('Invalid database previous key entries');
	}
	const previous: Record<string, string> = {};
	for (const [key, value] of entries) {
		previous[key] = value as string;
	}
	return { id, previous };
}

export function databaseKeyConfiguration(source: Record<string, string | undefined>) {
	try {
		const { id, previous } = parseDatabaseKeyRing(source);
		return {
			SYSCRAFT_DATABASE_KEY_ID: id,
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: JSON.stringify(previous),
		};
	} catch {
		throw Error('Invalid database encryption key configuration');
	}
}
