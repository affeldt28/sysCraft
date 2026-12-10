import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProduction } from '../../../../../ops/production/config';

it('prepares a persistent private managed database configuration with separate administrator credentials', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'syscraft-production-config-'));
	try {
		await writeFile(
			join(directory, 'custom.env'),
			'SYSCRAFT_RELEASE_CHANNEL=prerelease\nRUST_LOG=debug\nBETTER_AUTH_SECRET=ignored\n',
			{ mode: 0o600 },
		);
		const first = await prepareProduction(
			{ SYSCRAFT_PUBLIC_URL: 'https://syscraft.example' },
			directory,
		);
		const again = await prepareProduction(
			{ SYSCRAFT_PUBLIC_URL: 'https://syscraft.example' },
			directory,
		);
		expect(first.app.DATABASE_URL).toBe(again.app.DATABASE_URL);
		expect(first.app.SYSCRAFT_DATABASE_ENCRYPTION_KEY).toBe(
			again.app.SYSCRAFT_DATABASE_ENCRYPTION_KEY,
		);
		expect(first.app.SYSCRAFT_DATABASE_ENCRYPTION_KEY).not.toBe(first.app.BETTER_AUTH_SECRET);
		expect(first.app.SYSCRAFT_RELEASE_CHANNEL).toBe('prerelease');
		expect(first.app.SYSCRAFT_TRUST_PROXY).toBe('1');
		expect(first.app.SYSCRAFT_CONFIG_FORMAT).toBe('1');
		expect(first.app.BETTER_AUTH_SECRET).toMatch(/^[a-f0-9]{64}$/);
		expect((await stat(join(directory, 'database-encryption-key'))).mode & 0o777).toBe(0o600);
		const url = new URL(first.app.DATABASE_URL ?? '');
		expect(url.username).toBe('syscraft_control');
		expect(url.pathname).toBe('/syscraft');
		expect(url.hostname).toBe('127.0.0.1');
		const admin = (await readFile(join(directory, 'postgres-admin-password'), 'utf8')).trim();
		expect(url.password).not.toBe(admin);
		const runtime = await readFile(join(directory, 'app.env'), 'utf8');
		expect(runtime).not.toContain(admin);
		expect(runtime).not.toContain('syscraft_cluster_admin');
		expect((await stat(join(directory, 'app.env'))).mode & 0o777).toBe(0o600);
		expect(first.app.SYSCRAFT_DEV_MANAGED).toBe('0');
		await expect(
			prepareProduction({ SYSCRAFT_PUBLIC_URL: 'http://public.example' }, directory),
		).rejects.toThrow();
		await expect(
			prepareProduction({ SYSCRAFT_PUBLIC_URL: 'https://public.example/extra' }, directory),
		).rejects.toThrow();
		await chmod(join(directory, 'custom.env'), 0o644);
		await expect(
			prepareProduction({ SYSCRAFT_PUBLIC_URL: 'https://syscraft.example' }, directory),
		).rejects.toThrow('private permissions');
		await chmod(join(directory, 'custom.env'), 0o600);
		await chmod(join(directory, 'database-encryption-key'), 0o644);
		await expect(
			prepareProduction({ SYSCRAFT_PUBLIC_URL: 'https://syscraft.example' }, directory),
		).rejects.toThrow('private permissions');
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
