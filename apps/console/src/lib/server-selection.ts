export interface ServerSelectionCandidate {
	server: {
		id: string;
		name: string;
		hostname: string;
		isLocal?: boolean;
		transportMode?: string;
	};
}

export function selectDefaultServerId(servers: ServerSelectionCandidate[]): string {
	const explicitLocal = servers.find(({ server }) => server.isLocal === true);
	if (explicitLocal) return explicitLocal.server.id;

	const namedLocal = servers.find(({ server }) => {
		const host = server.hostname.trim().toLowerCase();
		const name = server.name.trim().toLowerCase();
		return (
			host === 'localhost' ||
			host === '127.0.0.1' ||
			host === '::1' ||
			host.endsWith('.local') ||
			host.endsWith('.localhost') ||
			name.includes('local')
		);
	});
	if (namedLocal) return namedLocal.server.id;

	const staticServer = servers.find(({ server }) => server.transportMode === 'static');
	if (staticServer) return staticServer.server.id;

	if (servers.length === 1) return servers[0]!.server.id;
	return '';
}
