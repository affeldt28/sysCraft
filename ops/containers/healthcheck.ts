import { request } from 'node:http';

const options =
	process.argv[2] === 'agent'
		? {
				socketPath: process.env.SYSCRAFT_AGENT_SOCKET ?? '/run/syscraft/agent.sock',
				path: '/ready',
			}
		: { hostname: '127.0.0.1', port: 3000, path: '/ready' };
await new Promise<void>((resolve, reject) => {
	const probe = request(options, (response) => {
		response.resume();
		if (response.statusCode === 200) resolve();
		else reject(new Error('Service is not ready'));
	});
	probe.setTimeout(3000, () => probe.destroy(new Error('Readiness timeout')));
	probe.on('error', reject);
	probe.end();
}).catch(() => {
	process.exitCode = 1;
});
