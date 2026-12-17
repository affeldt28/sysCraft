import { randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { databaseKeyConfiguration } from '../database-keys';
export const root = resolve(import.meta.dirname, '../..');
export const directory = resolve(
	process.env.SYSCRAFT_DEV_DIRECTORY ?? resolve(root, '.sysCraft/console/development'),
);
export const runtimeFile = resolve(directory, 'runtime.json');
function resolvePrivatePath(envName: string, rawValue: string | undefined, defaultPath: string) {
	const configured = rawValue?.trim();
	const resolved = configured ? resolve(configured) : defaultPath;
	if (
		configured &&
		(!isAbsolute(configured) || dirname(resolved) === resolved || dirname(resolved) === '/')
	)
		throw new Error(`${envName} must be an absolute path inside a private directory`);
	return resolved;
}
export async function prepareDevelopment(
	sourceEnv: Record<string, string | undefined> = process.env,
	outputDirectory = directory,
) {
	if (sourceEnv.NODE_ENV === 'production')
		throw new Error('Managed development cannot run in production');
	await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
	const secretsFile = resolve(outputDirectory, 'secrets.json');
	let secrets: { auth: string; agent: string };
	try {
		secrets = JSON.parse(await readFile(secretsFile, 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		secrets = { auth: randomBytes(32).toString('hex'), agent: randomBytes(32).toString('hex') };
		await writeFile(secretsFile, JSON.stringify(secrets), { mode: 0o600, flag: 'wx' });
	}
	if (!/^[a-f0-9]{64}$/.test(secrets.auth) || !/^[a-f0-9]{64}$/.test(secrets.agent))
		throw new Error('Invalid local development secrets; restore the private secrets file');
	const databaseKeyFile = resolve(outputDirectory, 'database-encryption-key');
	let databaseKey: string;
	try {
		databaseKey = (await readFile(databaseKeyFile, 'utf8')).trim();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		databaseKey = randomBytes(32).toString('hex');
		await writeFile(databaseKeyFile, databaseKey + '\n', { mode: 0o600, flag: 'wx' });
	}
	if ((await stat(databaseKeyFile)).mode & 0o077)
		throw new Error('Database encryption key must have private permissions');
	if (!/^[a-f0-9]{64}$/.test(databaseKey))
		throw new Error('Invalid database encryption key; restore the private key file');
	const port = Number(sourceEnv.SYSCRAFT_DEV_PORT ?? 3000);
	if (!Number.isInteger(port) || port < 1024 || port > 65535)
		throw new Error('SYSCRAFT_DEV_PORT must be between 1024 and 65535');
	const socket = resolvePrivatePath(
		'SYSCRAFT_AGENT_SOCKET',
		sourceEnv.SYSCRAFT_AGENT_SOCKET,
		resolve(outputDirectory, 'agent.sock'),
	);
	const agentState = resolvePrivatePath(
		'SYSCRAFT_AGENT_STATE',
		sourceEnv.SYSCRAFT_AGENT_STATE,
		resolve(outputDirectory, 'agent/operations.json'),
	);
	const env = {
		NODE_ENV: 'development',
		SYSCRAFT_DEV_MANAGED: '1',
		SYSCRAFT_DEV_DATABASE: resolve(outputDirectory, 'database'),
		BETTER_AUTH_SECRET: secrets.auth,
		SYSCRAFT_DATABASE_ENCRYPTION_KEY: databaseKey,
		...databaseKeyConfiguration(sourceEnv),
		BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
		SYSCRAFT_AGENT_TOKEN: secrets.agent,
		SYSCRAFT_AGENT_ID: 'syscraft-development',
		SYSCRAFT_AGENT_SOCKET: socket,
		SYSCRAFT_AGENT_STATE: agentState,
		SYSCRAFT_AGENTS: JSON.stringify({
			local: {
				transport: 'unix',
				socket,
				identity: 'syscraft-development',
				tokenEnv: 'SYSCRAFT_AGENT_TOKEN',
			},
		}),
	};
	await writeFile(resolve(outputDirectory, 'runtime.json'), JSON.stringify({ port, env }), {
		mode: 0o600,
	});
	return { port, env };
}
export async function developmentConfig() {
	return JSON.parse(await readFile(runtimeFile, 'utf8')) as Awaited<
		ReturnType<typeof prepareDevelopment>
	>;
}
