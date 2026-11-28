import { randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { databaseKeyConfiguration } from '../../tooling/database-keys';
export const productionDirectory = '/etc/syscraft';
export async function prepareProduction(
	source: Record<string, string | undefined>,
	directory = productionDirectory,
) {
	const url = new URL(source.SYSCRAFT_PUBLIC_URL ?? '');
	if (
		url.protocol !== 'https:' ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== '/'
	)
		throw new Error('SYSCRAFT_PUBLIC_URL must be an HTTPS origin');
	const port = Number(source.SYSCRAFT_POSTGRES_PORT ?? 5432);
	if (!Number.isInteger(port) || port < 1024 || port > 65535)
		throw new Error('Invalid PostgreSQL port');
	await mkdir(directory, { recursive: true, mode: 0o700 });
	async function secret(name: string) {
		const path = resolve(directory, name);
		try {
			const value = (await readFile(path, 'utf8')).trim();
			if (!/^[a-f0-9]{64}$/.test(value)) throw new Error(`Invalid ${name} secret`);
			return value;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			const value = randomBytes(32).toString('hex');
			await writeFile(path, value + '\n', { mode: 0o600, flag: 'wx' });
			return value;
		}
	}
	await secret('postgres-admin-password');
	const password = await secret('syscraft-database-password');
	const auth = await secret('auth-secret');
	const agent = await secret('agent-token');
	const databaseKey = await secret('database-encryption-key');
	if ((await stat(resolve(directory, 'database-encryption-key'))).mode & 0o077)
		throw new Error('Database encryption key must have private permissions');
	const socket = source.SYSCRAFT_AGENT_SOCKET ?? '/run/syscraft/agent.sock';
	if (!socket.startsWith('/') || socket.includes('\n'))
		throw new Error('Agent socket must be an absolute path');
	const app = {
		NODE_ENV: 'production',
		SYSCRAFT_MODE: 'live',
		SYSCRAFT_DEV_MANAGED: '0',
		DATABASE_URL: `postgresql://syscraft_control:${password}@${source.SYSCRAFT_CONTAINER === '1' ? 'postgres:5432' : `127.0.0.1:${port}`}/syscraft`,
		BETTER_AUTH_URL: url.origin,
		BETTER_AUTH_SECRET: auth,
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: databaseKey,
		...databaseKeyConfiguration(source),
		SYSCRAFT_AGENT_SOCKET: socket,
		SYSCRAFT_AGENT_TOKEN: agent,
		SYSCRAFT_AGENT_ID: 'syscraft-local',
	};
	const agentEnv = {
		SYSCRAFT_AGENT_STATE:
			source.SYSCRAFT_AGENT_STATE ?? '/var/lib/syscraft/agent/operations.json',
		SYSCRAFT_VOLUME_ROOT: '/var/lib/syscraft',
		SYSCRAFT_BACKUP_ROOT: '/var/lib/syscraft/backups',
		SYSCRAFT_AGENT_SOCKET: socket,
		SYSCRAFT_AGENT_TOKEN: agent,
		SYSCRAFT_AGENT_ID: 'syscraft-local',
		RUST_LOG: 'info',
	};
	const encode = (values: Record<string, string>) =>
		Object.entries(values)
			.map(([key, value]) => `${key}=${JSON.stringify(value)}`)
			.join('\n') + '\n';
	await writeFile(resolve(directory, 'app.env'), encode(app), { mode: 0o600 });
	await writeFile(resolve(directory, 'agent.env'), encode(agentEnv), { mode: 0o600 });
	return {
		directory,
		port,
		app,
		composeEnv: { SYSCRAFT_DEPLOY_DIRECTORY: directory, SYSCRAFT_POSTGRES_PORT: String(port) },
	};
}
