/** Portable loopback bridge to the dedicated nested test daemon; never forwards the host Docker socket. */
import { createConnection, createServer } from 'node:net';

const socket = process.argv[2];
if (!socket?.startsWith('/tmp/syscraft-docker-test.'))
	throw Error('Dedicated temporary socket required');
const server = createServer({ allowHalfOpen: true }, (client) => {
	const upstream = createConnection({ host: '127.0.0.1', port: 23750, allowHalfOpen: true });
	client.pipe(upstream).pipe(client);
	client.on('error', () => upstream.destroy());
	upstream.on('error', () => client.destroy());
});
server.listen(socket);
