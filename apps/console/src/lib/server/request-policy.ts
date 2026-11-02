/** Mutation origins are pinned to configuration, rather than an untrusted Host header. */
export function sameOriginMutation(headers: Headers, canonicalUrl: string) {
	try {
		const site = headers.get('sec-fetch-site');
		return (
			headers.get('origin') === new URL(canonicalUrl).origin &&
			(!site || site === 'same-origin')
		);
	} catch {
		return false;
	}
}

/** Allow browsers that omit Origin only when Referer matches the configured local origin. */
export function localSetupMutation(headers: Headers, canonicalUrl: string) {
	try {
		const canonical = new URL(canonicalUrl);
		if (
			canonical.protocol !== 'http:' ||
			!['127.0.0.1', 'localhost'].includes(canonical.hostname)
		)
			return false;
		if (headers.has('origin')) return sameOriginMutation(headers, canonical.origin);
		const site = headers.get('sec-fetch-site');
		const referer = headers.get('referer');
		return (
			(!site || site === 'same-origin') &&
			referer !== null &&
			new URL(referer).origin === canonical.origin
		);
	} catch {
		return false;
	}
}
