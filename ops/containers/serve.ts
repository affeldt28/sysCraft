import { resolve, sep } from 'node:path';
import handler from '../../apps/console/dist/server/server';
import { disconnectAllAgentSessions } from '../../apps/console/src/lib/server/agent-tunnel';
import { closeDatabase } from '../../apps/console/src/lib/server/db';
import { stopWorker } from '../../apps/console/src/lib/server/operations';
import { startReleaseChecks, stopReleaseChecks } from './releases';

startReleaseChecks();
const client = resolve('apps/console/dist/client');
const assetsPrefix = `${resolve(client, 'assets')}${sep}`;

function withSecurityHeaders(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set('x-content-type-options', 'nosniff');
	headers.set('x-frame-options', 'DENY');
	headers.set('referrer-policy', 'strict-origin-when-cross-origin');
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

const server = Bun.serve({
	hostname: '0.0.0.0',
	port: 3000,
	async fetch(request) {
		const path = resolve(client, `.${new URL(request.url).pathname}`);
		if (path.startsWith(client + sep)) {
			const file = Bun.file(path);
			if (await file.exists()) {
				const headers = new Headers();
				if (path.startsWith(assetsPrefix)) {
					headers.set('cache-control', 'public, max-age=31536000, immutable');
				}
				return withSecurityHeaders(new Response(file, { headers }));
			}
		}
		return withSecurityHeaders(await handler.fetch(request));
	},
});

let shuttingDown = false;
async function gracefulShutdown(signal: string) {
	if (shuttingDown) return;
	shuttingDown = true;
	process.stdout.write(
		`${JSON.stringify({ timestamp: new Date().toISOString(), level: 'info', component: 'syscraft-web', message: 'shutdown_started', signal })}\n`,
	);
	const forceTimer = setTimeout(() => {
		process.stderr.write(
			`${JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', component: 'syscraft-web', message: 'shutdown_timeout' })}\n`,
		);
		process.exit(1);
	}, 15_000);
	forceTimer.unref();

	try {
		stopReleaseChecks();
		await server.stop();
		await stopWorker(10_000);
		disconnectAllAgentSessions();
		await closeDatabase();
		clearTimeout(forceTimer);
		process.stdout.write(
			`${JSON.stringify({ timestamp: new Date().toISOString(), level: 'info', component: 'syscraft-web', message: 'shutdown_complete' })}\n`,
		);
		process.exit(0);
	} catch (error) {
		clearTimeout(forceTimer);
		process.stderr.write(
			`${JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', component: 'syscraft-web', message: 'shutdown_failed', error: String(error) })}\n`,
		);
		process.exit(1);
	}
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
