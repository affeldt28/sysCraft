import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProduction } from '../../../../../ops/production/config';

it('prepares a persistent private managed database configuration with separate administrator credentials', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'ferrix-production-config-'));
	try {
		const first = await prepareProduction(
			{ FERRIX_PUBLIC_URL: 'https://ferrix.example' },
			directory,
		);
		const again = await prepareProduction(
			{ FERRIX_PUBLIC_URL: 'https://ferrix.example' },
			directory,
		);
		expect(first.app.DATABASE_URL).toBe(again.app.DATABASE_URL);
		const url = new URL(first.app.DATABASE_URL);
		expect(url.username).toBe('ferrix_control');
		expect(url.pathname).toBe('/ferrix');
		expect(url.hostname).toBe('127.0.0.1');
		const admin = (await readFile(join(directory, 'postgres-admin-password'), 'utf8')).trim();
		expect(url.password).not.toBe(admin);
		const runtime = await readFile(join(directory, 'app.env'), 'utf8');
		expect(runtime).not.toContain(admin);
		expect(runtime).not.toContain('ferrix_cluster_admin');
		expect((await stat(join(directory, 'app.env'))).mode & 0o777).toBe(0o600);
		expect(first.app.FERRIX_DEV_MANAGED).toBe('0');
		await expect(
			prepareProduction({ FERRIX_PUBLIC_URL: 'http://public.example' }, directory),
		).rejects.toThrow();
		await expect(
			prepareProduction({ FERRIX_PUBLIC_URL: 'https://public.example/extra' }, directory),
		).rejects.toThrow();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
