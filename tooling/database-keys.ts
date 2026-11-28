// Shared by private development/deployment configuration generation; never reads database metadata.
export function databaseKeyConfiguration(source: Record<string, string | undefined>) {
	try {
		const id = source.SYSCRAFT_DATABASE_KEY_ID ?? 'primary-v1';
		if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw Error();
		const previous: unknown = JSON.parse(source.SYSCRAFT_DATABASE_PREVIOUS_KEYS ?? '{}');
		if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw Error();
		const entries = Object.entries(previous);
		if (
			entries.length > 4 ||
			Object.hasOwn(previous, id) ||
			entries.some(
				([key, value]) =>
					!/^[a-z0-9][a-z0-9-]{0,31}$/.test(key) ||
					typeof value !== 'string' ||
					!/^[a-f0-9]{64}$/.test(value),
			)
		)
			throw Error();
		return {
			SYSCRAFT_DATABASE_KEY_ID: id,
			SYSCRAFT_DATABASE_PREVIOUS_KEYS: JSON.stringify(previous),
		};
	} catch {
		throw Error('Invalid database encryption key configuration');
	}
}
