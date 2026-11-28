/** Both loopback names are trusted on the configured development port. */
export function localDevelopmentOrigins(canonical: URL): string[] {
	if (canonical.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(canonical.hostname))
		return [];
	const alternate = new URL(canonical.origin);
	alternate.hostname = canonical.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
	return [canonical.origin, alternate.origin];
}

/** Mutation origins are pinned to configuration, rather than an untrusted Host header. */
export function sameOriginMutation(
	headers: Headers,
	canonicalUrl: string,
	localDevelopment = false,
) {
	try {
		const canonical = new URL(canonicalUrl);
		const origin = headers.get('origin') ?? '';
		const site = headers.get('sec-fetch-site');
		return (
			(!site || site === 'same-origin') &&
			(origin === canonical.origin ||
				(localDevelopment && localDevelopmentOrigins(canonical).includes(origin)))
		);
	} catch {
		return false;
	}
}

/** Allow browsers that omit Origin only when Referer matches an allowed loopback origin. */
export function localSetupMutation(headers: Headers, canonicalUrl: string) {
	try {
		const origins = localDevelopmentOrigins(new URL(canonicalUrl));
		if (headers.has('origin'))
			return origins.some((origin) => sameOriginMutation(headers, origin));
		const site = headers.get('sec-fetch-site');
		const referer = headers.get('referer');
		return (
			(!site || site === 'same-origin') &&
			referer !== null &&
			origins.includes(new URL(referer).origin)
		);
	} catch {
		return false;
	}
}
