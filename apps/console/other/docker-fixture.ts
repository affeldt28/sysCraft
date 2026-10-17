import { createServer } from 'node:http';
export const fixtureContainerId = 'a'.repeat(64);
/** Dedicated read-only Docker API fixture: never connects to a host Docker daemon. */
export function dockerFixture() {
	const id = fixtureContainerId;
	return createServer((request, response) => {
		if (request.method !== 'GET') {
			response.writeHead(405);
			response.end();
			return;
		}
		const path = request.url?.replace(/^\/v[\d.]+/, '').split('?')[0];
		response.setHeader('content-type', 'application/json');
		if (path === '/containers/json')
			response.end(
				JSON.stringify([
					{
						Id: id,
						Names: ['/integration-container'],
						Image: 'ferrix/integration-fixture:1',
						State: 'running',
						Status: 'Up 10 minutes (healthy)',
						Created: 1700000000,
						Ports: [],
						Labels: { 'ferrix.managed': 'false', sensitive: 'hidden-test-value' },
					},
				]),
			);
		else if (path === `/containers/${id}/json`)
			response.end(
				JSON.stringify({
					Id: id,
					Name: '/integration-container',
					Config: {
						Image: 'ferrix/integration-fixture:1',
						Env: ['TEST_SECRET=hidden-test-value'],
						Labels: { sensitive: 'hidden-test-value' },
					},
					State: {
						Status: 'running',
						Running: true,
						StartedAt: new Date().toISOString(),
					},
					HostConfig: {
						Memory: 268435456,
						NanoCpus: 1000000000,
						RestartPolicy: { Name: 'no' },
					},
					NetworkSettings: { Networks: { fixture: { IPAddress: '172.31.0.2' } } },
					Mounts: [],
				}),
			);
		else if (path === `/containers/${id}/stats`)
			response.end(
				JSON.stringify({
					read: new Date().toISOString(),
					cpu_stats: {
						cpu_usage: { total_usage: 200 },
						system_cpu_usage: 2000,
						online_cpus: 4,
					},
					precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
					memory_stats: {
						usage: 10485760,
						limit: 268435456,
						stats: { inactive_file: 1024 },
					},
					networks: { eth0: { rx_bytes: 1024, tx_bytes: 2048 } },
					blkio_stats: {
						io_service_bytes_recursive: [
							{ op: 'Read', value: 256 },
							{ op: 'Write', value: 512 },
						],
					},
				}),
			);
		else if (path === `/containers/${id}/logs`) {
			const body = Buffer.from(
				`${new Date().toISOString()} Isolated integration fixture is ready.\n`,
			);
			const header = Buffer.alloc(8);
			header[0] = 1;
			header.writeUInt32BE(body.length, 4);
			response.setHeader('content-type', 'application/vnd.docker.raw-stream');
			response.end(Buffer.concat([header, body]));
		} else {
			response.statusCode = 404;
			response.end(JSON.stringify({ message: 'fixture route not found' }));
		}
	});
}
