import { randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { databaseKeyConfiguration } from '../../tooling/database-keys';

export const productionDirectory = '/etc/syscraft';

const RESERVED_KEYS = new Set([
	'NODE_ENV',
	'SYSCRAFT_DEV_MANAGED',
	'DATABASE_URL',
	'BETTER_AUTH_URL',
	'BETTER_AUTH_SECRET',
	'SYSCRAFT_DATABASE_ENCRYPTION_KEY',
	'SYSCRAFT_AGENT_TOKEN',
	'SYSCRAFT_AGENT_ID',
]);

const ALLOWED_CUSTOM_KEY = /^(?:SYSCRAFT_[A-Z0-9_]+|RUST_LOG)$/;

async function readCustomOverrides(directory: string): Promise<Record<string, string>> {
	const customPath = resolve(directory, 'custom.env');
	let info: Awaited<ReturnType<typeof stat>>;
	try {
		info = await stat(customPath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
		throw error;
	}
	if (info.mode & 0o077) {
		throw new Error('Custom environment overrides file must have private permissions');
	}
	const raw = await readFile(customPath, 'utf8');
	const overrides: Record<string, string> = {};
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const eq = trimmed.indexOf('=');
		if (eq <= 0) continue;
		const key = trimmed.slice(0, eq).trim();
		if (!ALLOWED_CUSTOM_KEY.test(key) || RESERVED_KEYS.has(key)) continue;
		let value = trimmed.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			try {
				value = value.startsWith('"') ? (JSON.parse(value) as string) : value.slice(1, -1);
			} catch {
				continue;
			}
		}
		if (!value.includes('\n')) overrides[key] = value;
	}
	return overrides;
}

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
			await writeFile(path, `${value}\n`, { mode: 0o600, flag: 'wx' });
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

	const customOverrides = await readCustomOverrides(directory);
	const mergedSource = { ...source, ...customOverrides };

	const app: Record<string, string> = {
		...customOverrides,
		NODE_ENV: 'production',
		SYSCRAFT_DEV_MANAGED: '0',
		SYSCRAFT_CONFIG_FORMAT: '1',
		SYSCRAFT_TRUST_PROXY: mergedSource.SYSCRAFT_TRUST_PROXY ?? '1',
		SYSCRAFT_RESTIC_BIN: mergedSource.SYSCRAFT_RESTIC_BIN ?? '/usr/local/bin/restic',
		DATABASE_URL: `postgresql://syscraft_control:${password}@${source.SYSCRAFT_CONTAINER === '1' ? 'postgres:5432' : `127.0.0.1:${port}`}/syscraft`,
		BETTER_AUTH_URL: url.origin,
		BETTER_AUTH_SECRET: auth,
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: databaseKey,
		...databaseKeyConfiguration(mergedSource),
		SYSCRAFT_AGENT_SOCKET: socket,
		SYSCRAFT_AGENT_TOKEN: agent,
		SYSCRAFT_AGENT_ID: 'syscraft-local',
	};
	const agentEnv: Record<string, string> = {
		SYSCRAFT_AGENT_STATE:
			mergedSource.SYSCRAFT_AGENT_STATE ?? '/var/lib/syscraft/agent/operations.json',
		SYSCRAFT_VOLUME_ROOT: '/var/lib/syscraft',
		SYSCRAFT_BACKUP_ROOT: '/var/lib/syscraft/backups',
		SYSCRAFT_RESTIC_BIN: mergedSource.SYSCRAFT_RESTIC_BIN ?? '/usr/local/bin/restic',
		SYSCRAFT_AGENT_SOCKET: socket,
		SYSCRAFT_AGENT_TOKEN: agent,
		SYSCRAFT_AGENT_ID: 'syscraft-local',
		RUST_LOG: mergedSource.RUST_LOG ?? 'info',
	};
	const encode = (values: Record<string, string>) =>
		`${Object.entries(values)
			.map(([key, value]) => `${key}=${JSON.stringify(value)}`)
			.join('\n')}\n`;
	await writeFile(resolve(directory, 'app.env'), encode(app), { mode: 0o600 });
	await writeFile(resolve(directory, 'agent.env'), encode(agentEnv), { mode: 0o600 });
	return {
		directory,
		port,
		app,
		composeEnv: { SYSCRAFT_DEPLOY_DIRECTORY: directory, SYSCRAFT_POSTGRES_PORT: String(port) },
	};
}
