export function readAgentConfig(env: Record<string, string | undefined>) {
	const url = new URL(env.FERRIX_AGENT_URL ?? 'http://127.0.0.1:8081');
	if (
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	) {
		throw new Error(
			'FERRIX_AGENT_URL must be an HTTP(S) URL without credentials, query, or fragment',
		);
	}
	const token = env.FERRIX_AGENT_TOKEN;
	if (!token || !/^[a-f0-9]{64}$/.test(token)) {
		throw new Error(
			'FERRIX_AGENT_TOKEN must contain 64 lowercase hex characters; generate with openssl rand -hex 32',
		);
	}
	return { url, token };
}
