import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { verifySecurityFlow } from './security-flow';

const restore =
	process.env.SYSCRAFT_TEST_WORDPRESS_RESTORE === '1' &&
	process.env.SYSCRAFT_TEST_BACKUP_VOLUME === '1' &&
	Boolean(process.env.SYSCRAFT_RESTIC_BIN);
test.skip(
	process.env.SYSCRAFT_TEST_BROWSER_HOSTING !== '1' && !restore,
	'Requires the dedicated real-Docker hosting test environment',
);
test(
	restore
		? 'restores WordPress to a live hostname and retains its original files'
		: 'provisions WordPress, manages a plugin, recreates the runtime and retains data on deletion',
	async ({ page }, testInfo) => {
		test.setTimeout(600000);
		page.setDefaultTimeout(15000);
		await page.goto('/login');
		await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
		await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
		await page.getByRole('button', { name: 'Sign in', exact: true }).click();
		await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
		await page.goto('/servers');
		const servers = page.getByRole('table').filter({
			has: page.getByRole('columnheader', { name: 'Last successful connection' }),
		});
		const registeredHost = servers.getByRole('link', {
			name: 'Hosting test host',
			exact: true,
		});
		await expect(
			registeredHost.or(page.getByRole('heading', { name: 'No results found', exact: true })),
		).toBeVisible({ timeout: 15000 });
		if ((await registeredHost.count()) === 0) {
			await page.goto('/servers/new');
			await page
				.getByRole('textbox', { name: 'Display name', exact: true })
				.fill('Hosting test host');
			await page
				.getByRole('textbox', { name: 'Hostname', exact: true })
				.fill('hosting-test.local');
			await page.getByRole('button', { name: 'Register server', exact: true }).click();
			await expect(registeredHost).toBeVisible();
		}
		await page.goto('/databases/instances/new');
		await page
			.getByRole('textbox', { name: 'Display name', exact: true })
			.fill('Shared hosting MariaDB');
		await page.getByRole('combobox', { name: 'Target server', exact: true }).click();
		await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
		await page.getByRole('button', { name: 'Deploy instance', exact: true }).click();
		await expect(
			page.getByRole('heading', { name: 'Shared hosting MariaDB', exact: true }),
		).toBeVisible();
		await expect(
			page
				.getByText('Succeeded · 100%', { exact: true })
				.or(page.getByText(/^(Failed|Interrupted) ·/)),
		).toBeVisible({ timeout: 240000 });
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(1, {
			timeout: 5000,
		});
		await page.goto('/websites/new');
		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await page.getByLabel('Website name', { exact: true }).fill('Browser WordPress');
		await page.getByLabel('Site title', { exact: true }).fill('Browser WordPress site');
		await page.getByRole('combobox', { name: 'Server', exact: true }).click();
		await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await page
			.getByLabel('Primary hostname', { exact: true })
			.fill('browser-wordpress.localhost');
		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await page.getByLabel('WordPress administrator', { exact: true }).fill('browser-owner');
		await page.getByLabel('Administrator email', { exact: true }).fill('browser@example.test');
		await page
			.getByLabel('Administrator password', { exact: true })
			.fill('browser-isolated-site-password-123!');
		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await expect(page.getByText('Browser WordPress', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Provision WordPress', exact: true }).click();
		await expect(
			page.getByRole('heading', { name: 'Browser WordPress', exact: true }),
		).toBeVisible();
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(1, {
			timeout: 480000,
		});
		await expect(page.getByRole('link', { name: 'Open website', exact: true })).toBeVisible();
		const siteUrl = page.url();
		if (restore) {
			const hostname = 'browser-wordpress.localhost';
			const repository = 'WordPress recovery repository';
			const policy = 'WordPress recovery policy';
			const siteId = new URL(siteUrl).pathname.split('/').filter(Boolean).at(-1)!;
			expect(siteId).toMatch(/^[a-f0-9-]{36}$/);
			const container = `syscraft-${siteId.replaceAll('-', '')}-wordpress`;
			const marker = '/var/www/html/wp-content/syscraft-recovery-proof.txt';
			const writeMarker = (value: string) =>
				execFileSync('docker', ['exec', '-i', container, 'tee', marker], { input: value });
			const readMarker = async () => {
				const response = await page.request.get(
					'http://127.0.0.1:8080/wp-content/syscraft-recovery-proof.txt',
					{ headers: { Host: `${hostname}:8080` }, maxRedirects: 0 },
				);
				expect(response.status()).toBe(200);
				return response.text();
			};
			writeMarker('captured-file');
			await expect.poll(readMarker).toBe('captured-file');
			await page.goto('/backups/storage');
			await page
				.getByRole('textbox', { name: 'Repository name', exact: true })
				.fill(repository);
			await page.getByRole('combobox', { name: 'Server', exact: true }).click();
			await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
			await page.getByRole('button', { name: 'Initialize encrypted repository' }).click();
			await expect(page.getByRole('row').filter({ hasText: repository })).toContainText(
				'ready',
				{ timeout: 60000 },
			);
			await page.goto('/backups/schedules');
			await page.getByRole('textbox', { name: 'Policy name', exact: true }).fill(policy);
			await page.getByRole('combobox', { name: 'Repository', exact: true }).click();
			await page
				.getByRole('option', { name: `${repository} · Hosting test host`, exact: true })
				.click();
			await page.getByRole('combobox', { name: 'Source resource', exact: true }).click();
			await page
				.getByRole('option', { name: 'Browser WordPress · website', exact: true })
				.click();
			await page.getByRole('button', { name: 'Save backup policy' }).click();
			await page.getByRole('button', { name: `Actions for ${policy}`, exact: true }).click();
			await page.getByRole('menuitem', { name: 'Back up now', exact: true }).click();
			await page
				.getByRole('textbox', { name: `Type ${policy} to confirm`, exact: true })
				.fill(policy);
			await page.getByRole('button', { name: 'Start backup', exact: true }).click();
			const snapshot = page
				.getByRole('row')
				.filter({ hasText: 'Browser WordPress' })
				.getByRole('link', { name: /^[a-f0-9]{12}$/ });
			await expect(snapshot).toBeVisible({ timeout: 120000 });
			execFileSync('docker', [
				'exec',
				container,
				'test',
				'!',
				'-e',
				'/var/www/html/.maintenance',
			]);
			writeMarker('live-file-after-snapshot');
			await expect.poll(readMarker).toBe('live-file-after-snapshot');
			await snapshot.click();
			await page
				.getByRole('textbox', { name: 'Live primary hostname', exact: true })
				.fill(hostname);
			await page
				.getByRole('textbox', { name: 'Retype the live primary hostname', exact: true })
				.fill(hostname);
			await page
				.getByRole('combobox', { name: 'Overwrite and service downtime', exact: true })
				.click();
			await page.getByRole('option', { name: /I accept that the staged site/ }).click();
			await page
				.getByRole('button', { name: 'Queue WordPress overwrite', exact: true })
				.click();
			await expect(
				page.getByText('Resource restored and verified', { exact: true }),
			).toBeVisible({ timeout: 240000 });
			await expect.poll(readMarker).toBe('captured-file');
			expect(
				execFileSync('docker', ['exec', container, 'cat', marker], { encoding: 'utf8' }),
			).toBe('live-file-after-snapshot');
			return;
		}
		await page.getByRole('link', { name: 'Domains', exact: true }).click();
		const domainsUrl = page.url();
		await expect(page.getByText('Enabled in Traefik', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Inspect DNS', exact: true }).click();
		await expect(
			page.getByText('Expected endpoint hosting-test.local', { exact: true }),
		).toBeVisible();
		await expect(
			page.getByText('DNS records describe resolution. Domain ownership is unverified.'),
		).toBeVisible();
		await page.reload();
		await expect(page).toHaveURL(domainsUrl);
		await expect(
			page.getByText('Expected endpoint hosting-test.local', { exact: true }),
		).toBeVisible();
		await page.getByLabel('Additional hostname').fill('browser-alias.localhost');
		await page.getByRole('button', { name: 'Add alias', exact: true }).click();
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(2, {
			timeout: 30000,
		});
		const alias = page
			.getByRole('heading', { name: 'browser-alias.localhost', exact: true })
			.locator('..');
		await expect(alias.getByText('Enabled in Traefik', { exact: true })).toBeVisible({
			timeout: 30000,
		});
		for (const theme of ['light', 'dark'] as const) {
			await page.setViewportSize({ width: 390, height: 844 });
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
			await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^$/);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
			).toBe(true);
			const focus = alias.getByRole('button', {
				name: 'Set temporary HTTP redirect',
				exact: true,
			});
			await focus.focus();
			await expect(focus).toBeFocused();
			await focus.scrollIntoViewIfNeeded();
			await page.screenshot({ path: testInfo.outputPath(`domains-${theme}.png`) });
		}
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.emulateMedia({ colorScheme: 'light' });
		const aliasUrl = 'http://127.0.0.1:18080/redirect-check?source=alias';
		for (const [mode, code] of [
			['temporary', 302],
			['permanent', 301],
		] as const) {
			await alias
				.getByRole('button', { name: `Set ${mode} HTTP redirect`, exact: true })
				.click();
			await expect(
				alias.getByText(
					`HTTP ${mode} redirect to http://browser-wordpress.localhost:8080.`,
				),
			).toBeVisible({
				timeout: 30000,
			});
			const redirected = await page.request.get(aliasUrl, {
				headers: { host: 'browser-alias.localhost:8080' },
				maxRedirects: 0,
			});
			expect(redirected.status()).toBe(code);
			expect(redirected.headers().location).toBe(
				'http://browser-wordpress.localhost:8080/redirect-check?source=alias',
			);
		}
		await alias.getByRole('button', { name: 'Clear HTTP redirect', exact: true }).click();
		await expect(
			alias.getByText('HTTP permanent redirect to http://browser-wordpress.localhost:8080.'),
		).toHaveCount(0, {
			timeout: 30000,
		});
		await alias.getByRole('combobox', { name: 'Former primary HTTP routing' }).click();
		await page.getByRole('option', { name: 'Redirect temporarily' }).click();
		await alias
			.getByRole('button', { name: 'Make browser-alias.localhost primary', exact: true })
			.click();
		await expect(
			page.getByRole('heading', { name: 'browser-alias.localhost · Primary', exact: true }),
		).toBeVisible({ timeout: 30000 });
		const formerPrimary = await page.request.get(aliasUrl, {
			headers: { host: 'browser-wordpress.localhost:8080' },
			maxRedirects: 0,
		});
		expect(formerPrimary.status()).toBe(302);
		expect(formerPrimary.headers().location).toBe(
			'http://browser-alias.localhost:8080/redirect-check?source=alias',
		);
		await page
			.getByRole('button', { name: 'Make browser-wordpress.localhost primary', exact: true })
			.click();
		await expect(
			page.getByRole('heading', {
				name: 'browser-wordpress.localhost · Primary',
				exact: true,
			}),
		).toBeVisible({ timeout: 30000 });
		await alias
			.getByRole('button', { name: 'Remove alias browser-alias.localhost', exact: true })
			.click();
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(8, {
			timeout: 30000,
		});
		await expect(
			page.getByRole('heading', { name: 'browser-alias.localhost', exact: true }),
		).toHaveCount(0);
		await page.goto(siteUrl);
		if (process.env.SYSCRAFT_TEST_SECURITY_BROWSER === '1')
			await verifySecurityFlow(page, siteUrl);
		await page.goto('/proxy');
		await expect(
			page.getByRole('heading', { name: 'Reverse proxies', exact: true }),
		).toBeVisible();
		await page.getByRole('link', { name: 'Hosting test host', exact: true }).click();
		await expect(
			page.getByRole('heading', { name: 'Reverse proxy · Hosting test host', exact: true }),
		).toBeVisible();
		await expect(
			page.getByText('Host(`browser-wordpress.localhost`)', { exact: true }),
		).toBeVisible();
		await expect(page.getByText(/Status: running · Version: 3\.7\./)).toBeVisible();
		await page.goto(siteUrl);
		await page.getByRole('link', { name: 'WordPress', exact: true }).click();
		await expect(page.getByText(/Installed version: [0-9]/)).toBeVisible();
		const hello = page.locator('div.border-b').filter({ hasText: 'hello' });
		await hello.getByRole('button', { name: 'Activate', exact: true }).click();
		await expect(hello.getByRole('button', { name: 'Deactivate', exact: true })).toBeVisible({
			timeout: 30000,
		});
		await page.getByRole('link', { name: 'Settings', exact: true }).last().click();
		await page.getByLabel('PHP memory (MiB)', { exact: true }).fill('192');
		await page
			.getByLabel('I acknowledge downtime and the absence of an automatic recovery point.')
			.check();
		await page.getByRole('button', { name: 'Save and recreate runtime', exact: true }).click();
		await page.goto(siteUrl);
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(10, {
			timeout: 120000,
		});
		await page.getByRole('button', { name: 'Stop', exact: true }).click();
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(11, {
			timeout: 30000,
		});
		await page.getByRole('button', { name: 'Start', exact: true }).click();
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(12, {
			timeout: 30000,
		});
		await page.getByRole('link', { name: 'Settings', exact: true }).last().click();
		await page
			.getByLabel('Type Browser WordPress to remove this website')
			.fill('Browser WordPress');
		await expect(page.getByLabel('Permanently delete website files')).not.toBeChecked();
		await expect(
			page.getByLabel('Permanently delete website database and user'),
		).not.toBeChecked();
		await page.getByRole('button', { name: 'Remove website', exact: true }).click();
		await page.goto(siteUrl);
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(13, {
			timeout: 30000,
		});
		await expect(page.getByText('Status: deleted', { exact: false })).toBeVisible();
	},
);
