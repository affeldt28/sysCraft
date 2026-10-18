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
