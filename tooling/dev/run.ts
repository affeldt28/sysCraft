import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { developmentConfig, root } from './config';

const kind = process.argv[2];
const managed = Boolean(process.env.TURBO_HASH);
const config = managed ? await developmentConfig() : null;
const env: NodeJS.ProcessEnv = { ...process.env, ...config?.env };
// Managed development always uses its isolated PGlite database, never an external DATABASE_URL.
if (config) delete env.DATABASE_URL;
let child: ChildProcess | undefined;
let stopping = false;
const watchers: ReturnType<typeof watch>[] = [];
function stopChild() {
	if (!child?.pid) return;
	try {
		process.kill(-child.pid, 'SIGTERM');
	} catch {
		/* Child may have already exited. */
	}
}
function launch(command: string, args: string[]) {
	child = spawn(command, args, {
		cwd: kind === 'web' ? resolve(root, 'apps/console') : root,
		env,
		stdio: 'inherit',
		detached: true,
	});
	child.on('error', (error) => {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
		void shutdown();
	});
}
async function shutdown() {
	if (stopping) return;
	stopping = true;
	watchers.forEach((watcher) => watcher.close());
	stopChild();
	if (child?.exitCode === null)
		await new Promise<void>((resolve) => {
			child?.once('exit', () => resolve());
			setTimeout(resolve, 5000).unref();
		});
	process.exit(process.exitCode ?? 0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
if (kind === 'web') {
	launch('bun', [
		'run',
		'dev:app',
		...(config ? ['--port', String(config.port)] : []),
		...(process.env.SYSCRAFT_DEV_HOST ? ['--host', process.env.SYSCRAFT_DEV_HOST] : []),
		...process.argv.slice(3),
	]);
	child?.on('exit', (code) => {
		process.exitCode = code ?? 0;
		void shutdown();
	});
} else if (kind === 'agent') {
	if (config?.env.SYSCRAFT_MODE === 'demo') {
		process.stdout.write('Demo mode: agent is not required.\n');
		setInterval(() => undefined, 60000);
	} else {
		const { request } = await import('node:http');
		const { unlink } = await import('node:fs/promises');
		// Remove only a stale managed socket. Refuse to disturb an active agent.
		if (config) {
			const active = await new Promise<boolean>((resolve) => {
				const req = request(
					{ socketPath: config.env.SYSCRAFT_AGENT_SOCKET, path: '/health', timeout: 500 },
					(response) => {
						response.resume();
						resolve(true);
					},
				);
				req.on('error', () => resolve(false));
				req.on('timeout', () => {
					req.destroy();
					resolve(true);
				});
				req.end();
			});
			if (active) throw new Error('A development agent is already running');
			await unlink(config.env.SYSCRAFT_AGENT_SOCKET).catch((error) => {
				if (error.code !== 'ENOENT') throw error;
			});
		}
		// rustup may have just been installed, before the shell has loaded its PATH.
		const cargoBin = resolve(process.env.CARGO_HOME || resolve(homedir(), '.cargo'), 'bin');
		if (existsSync(resolve(cargoBin, 'cargo')))
			env.PATH = `${env.PATH ?? ''}${process.platform === 'win32' ? ';' : ':'}${cargoBin}`;
		const start = () => launch('cargo', ['run', '-p', 'syscraft-agent', '--locked']);
		let timer: ReturnType<typeof setTimeout> | undefined;
		let restarting = false;
		async function restart() {
			if (stopping || restarting) return;
			restarting = true;
			stopChild();
			if (child?.exitCode === null)
				await new Promise<void>((resolve) => child?.once('exit', () => resolve()));
			if (!stopping) start();
			restarting = false;
		}
		start();
		for (const path of ['apps/agent', 'apps/core', 'apps/database', 'Cargo.toml', 'Cargo.lock'])
			watchers.push(
				watch(resolve(root, path), { recursive: path.startsWith('apps/') }, () => {
					clearTimeout(timer);
					timer = setTimeout(() => void restart(), 200);
				}),
			);
	}
} else throw new Error('Expected web or agent development target');
