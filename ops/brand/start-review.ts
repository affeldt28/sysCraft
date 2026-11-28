// Real application, real agent, fresh PGlite state; disposable Docker only.
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { prepareDevelopment } from '../../tooling/dev/config';

if (
	process.env.SYSCRAFT_BRAND_REVIEW !== 'isolated' ||
	process.env.SYSCRAFT_CONTAINER !== '1' ||
	process.platform !== 'linux'
)
	throw new Error('Run only in the disposable Linux brand review worker.');
const info = JSON.parse(
	execFileSync('docker', ['info', '--format', '{{json .}}'], { encoding: 'utf8' }),
);
if (!info.Labels?.includes('io.syscraft.integration=true'))
	throw new Error('The selected Docker engine is not the dedicated integration fixture.');
const port = process.env.SYSCRAFT_REVIEW_PORT ?? '3019';
const config = await prepareDevelopment(
	{ ...process.env, SYSCRAFT_DEV_PORT: port },
	`/var/lib/syscraft/console/brand-review-${port}`,
);
await mkdir('/var/lib/syscraft/agent/brand-review', { recursive: true, mode: 0o700 });
const env = {
	...process.env,
	...config.env,
	DATABASE_URL: undefined,
	SYSCRAFT_AGENT_STATE: `/var/lib/syscraft/agent/brand-review/${port}.json`,
	SYSCRAFT_VOLUME_ROOT: '/var/lib/syscraft',
	SYSCRAFT_BACKUP_ROOT: '/var/lib/syscraft/backups',
	SYSCRAFT_DOCKER_SOCKET: '/var/run/docker.sock',
};
const agent = Bun.spawn(['/workspace/target/debug/syscraft-agent'], {
	env,
	stdout: 'ignore',
	stderr: 'ignore',
});
const web = Bun.spawn(['bun', 'run', 'dev:app', '--port', port, '--strictPort'], {
	cwd: '/workspace/apps/console',
	env,
	stdout: 'inherit',
	stderr: 'inherit',
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	process.on(signal, () => {
		web.kill(signal);
		agent.kill(signal);
	});
}
try {
	process.exitCode = await web.exited;
} finally {
	agent.kill();
}
