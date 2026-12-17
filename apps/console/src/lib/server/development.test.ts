import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { prepareDevelopment } from '../../../../../tooling/dev/config';
import { closeDatabase, database, initializeDatabase, managedDevelopment } from './db';
import { servers, user } from './db/schema';
import { createInitialAdmin } from './initial-admin';

it('prepares persistent private dev secrets without external database configuration', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-dev-config-'));
	try {
		const first = await prepareDevelopment({ SYSCRAFT_DEV_PORT: '3014' }, directory);
		const second = await prepareDevelopment({}, directory);
		expect(first.env.BETTER_AUTH_SECRET).toBe(second.env.BETTER_AUTH_SECRET);
		expect(first.env.SYSCRAFT_AGENT_TOKEN).toBe(second.env.SYSCRAFT_AGENT_TOKEN);
		expect(first.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY).toBe(
			second.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY,
		);
		expect(first.env.SYSCRAFT_DATABASE_ENCRYPTION_KEY).not.toBe(first.env.BETTER_AUTH_SECRET);
		expect((await stat(join(directory, 'database-encryption-key'))).mode & 0o777).toBe(0o600);
		expect(first.env.BETTER_AUTH_SECRET).not.toBe(first.env.SYSCRAFT_AGENT_TOKEN);
		expect(managedDevelopment(first.env)).toBe(true);
		expect(first.env.BETTER_AUTH_URL).toBe('http://127.0.0.1:3014');
		expect(first.env.SYSCRAFT_AGENT_SOCKET).toBe(join(directory, 'agent.sock'));
		expect(first.env.SYSCRAFT_AGENT_STATE).toBe(join(directory, 'agent', 'operations.json'));
		const customState = await prepareDevelopment(
			{ SYSCRAFT_AGENT_STATE: '/var/lib/syscraft/agent/custom.json' },
			directory,
		);
		expect(customState.env.SYSCRAFT_AGENT_STATE).toBe('/var/lib/syscraft/agent/custom.json');
		await expect(
			prepareDevelopment({ SYSCRAFT_AGENT_STATE: 'relative/operations.json' }, directory),
		).rejects.toThrow('SYSCRAFT_AGENT_STATE');
		await expect(
			prepareDevelopment({ SYSCRAFT_AGENT_STATE: '/operations.json' }, directory),
		).rejects.toThrow('SYSCRAFT_AGENT_STATE');
		const customSocket = await prepareDevelopment(
			{ SYSCRAFT_AGENT_SOCKET: '/run/syscraft/agent.sock' },
			directory,
		);
		expect(customSocket.env.SYSCRAFT_AGENT_SOCKET).toBe('/run/syscraft/agent.sock');
		expect(JSON.parse(customSocket.env.SYSCRAFT_AGENTS).local.socket).toBe(
			'/run/syscraft/agent.sock',
		);
		await expect(
			prepareDevelopment({ SYSCRAFT_AGENT_SOCKET: 'relative.sock' }, directory),
		).rejects.toThrow('SYSCRAFT_AGENT_SOCKET');
		await expect(
			prepareDevelopment({ SYSCRAFT_AGENT_SOCKET: '/agent.sock' }, directory),
		).rejects.toThrow('SYSCRAFT_AGENT_SOCKET');
		expect((await stat(join(directory, 'secrets.json'))).mode & 0o777).toBe(0o600);
		expect(
			JSON.parse(await readFile(join(directory, 'runtime.json'), 'utf8')).env
				.SYSCRAFT_DEV_DATABASE,
		).toBe(join(directory, 'database'));
		await expect(prepareDevelopment({ NODE_ENV: 'production' }, directory)).rejects.toThrow();
		await expect(
			prepareDevelopment({ SYSCRAFT_DEV_PORT: 'invalid' }, directory),
		).rejects.toThrow();
		await chmod(join(directory, 'database-encryption-key'), 0o644);
		await expect(prepareDevelopment({}, directory)).rejects.toThrow('private permissions');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
it('initializes file-backed PGlite, provisions exactly one administrator and preserves state after reopening', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-dev-database-'));
	vi.stubEnv('SYSCRAFT_DEV_MANAGED', '1');
	vi.stubEnv('SYSCRAFT_DEV_DATABASE', join(directory, 'database'));
	vi.stubEnv('NODE_ENV', 'development');
	try {
		expect(managedDevelopment()).toBe(true);
		await initializeDatabase();
		await initializeDatabase();
		expect(await database().db.select().from(servers)).toHaveLength(1);
		await createInitialAdmin({
			name: 'Local administrator',
			email: 'local@example.test',
			password: 'only-a-test-password-123!',
		});
		await expect(
			createInitialAdmin({
				name: 'Other',
				email: 'other@example.test',
				password: 'only-a-test-password-123!',
			}),
		).rejects.toMatchObject({ code: 'forbidden' });
		await closeDatabase();
		await initializeDatabase();
		expect((await database().db.select().from(user))[0]?.email).toBe('local@example.test');
		expect(await database().db.select().from(servers)).toHaveLength(1);
		expect(
			managedDevelopment({
				NODE_ENV: 'production',
				SYSCRAFT_DEV_MANAGED: '1',
				SYSCRAFT_DEV_DATABASE: 'somewhere',
			}),
		).toBe(false);
	} finally {
		await closeDatabase();
		vi.unstubAllEnvs();
		await rm(directory, { recursive: true, force: true });
	}
}, 20000);
