import { resolve, sep } from 'node:path';
import handler from '../../apps/console/dist/server/server';
import { startReleaseChecks } from './releases';

startReleaseChecks();
const client = resolve('apps/console/dist/client');
Bun.serve({
	hostname: '0.0.0.0',
	port: 3000,
	async fetch(request) {
		const path = resolve(client, `.${new URL(request.url).pathname}`);
		if (path.startsWith(client + sep)) {
			const file = Bun.file(path);
			if (await file.exists()) return new Response(file);
		}
		return handler.fetch(request);
	},
});
