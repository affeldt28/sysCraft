import { expect, type Page } from '@playwright/test';

// Called only by the real-Docker hosting fixture against its disposable loopback engine.
export async function verifySecurityFlow(page: Page, siteUrl: string) {
	await page.goto('/security/settings');
	const install = page.locator('form').filter({
		has: page.getByRole('heading', { name: 'Install managed CrowdSec', exact: true }),
	});
	await install.getByRole('combobox', { name: 'Server', exact: true }).click();
	await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
	await install.getByLabel('Confirm by entering the server name').fill('Wrong host');
	await install.getByRole('button', { name: 'Install CrowdSec', exact: true }).click();
	await expect(install.getByRole('alert')).toContainText('Server name does not match');
	await install.getByLabel('Confirm by entering the server name').fill('Hosting test host');
	const succeeded = page.getByText('Succeeded · 100%', { exact: true });
	await expect(succeeded.first()).toBeVisible();
	const before = await succeeded.count();
	await install.getByRole('button', { name: 'Install CrowdSec', exact: true }).click();
	await expect(succeeded).toHaveCount(before + 1, { timeout: 180000 });
	const ban = page
		.locator('form')
		.filter({ has: page.getByRole('heading', { name: 'Create an IP ban', exact: true }) });
	await ban.getByRole('combobox', { name: 'Managed server', exact: true }).click();
	await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
	await ban.getByLabel('IPv4, IPv6 or normalized CIDR').fill('192.0.2.77');
	await ban.getByRole('textbox', { name: 'Reason', exact: true }).fill('browser security test');
	await ban.getByLabel('Confirm by entering the exact target').fill('192.0.2.77');
	await ban
		.getByRole('combobox', { name: 'This can affect administrator access', exact: true })
		.click();
	await page
		.getByRole('option', {
			name: 'I checked management access and have console recovery access',
			exact: true,
		})
		.click();
	await ban.getByRole('button', { name: 'Queue ban', exact: true }).click();
	await expect(succeeded).toHaveCount(before + 2, { timeout: 30000 });
	const manual = page.locator('section[data-slot=card]').filter({
		has: page.getByRole('heading', { name: 'SysCraft-created decisions', exact: true }),
	});
	await expect(page.getByRole('cell', { name: '192.0.2.77', exact: true })).toBeVisible();
	await manual
		.getByRole('button', { name: 'Actions for Hosting test host', exact: true })
		.click();
	await page.getByRole('menuitem', { name: 'Remove SysCraft decision', exact: true }).click();
	await expect(succeeded).toHaveCount(before + 3, { timeout: 30000 });
	await expect(page.getByRole('cell', { name: '192.0.2.77', exact: true })).toHaveCount(0);
	await page.goto(`${siteUrl}/security`);
	await page.getByRole('combobox', { name: 'Policy preset', exact: true }).click();
	await page.getByRole('option', { name: 'Standard', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Include explicitly', exact: true }).check();
	await page.getByRole('button', { name: 'Review changes', exact: true }).click();
	await expect(
		page.getByRole('heading', { name: 'Review proposed change', exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Apply reviewed policy', exact: true }),
	).toBeDisabled();
	await page.getByLabel('Type Hosting test host to confirm').fill('Hosting test host');
	await page
		.getByRole('checkbox', {
			name: 'I approve service restarts and have recovery access outside SysCraft.',
			exact: true,
		})
		.check();
	await page.getByRole('button', { name: 'Apply reviewed policy', exact: true }).click();
	await page.goto('/security/settings');
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(before + 4, {
		timeout: 240000,
	});
	const rotation = page.locator('form').filter({
		has: page.getByRole('heading', { name: 'Review credential rotation', exact: true }),
	});
	await rotation.getByRole('combobox', { name: 'Rotation server', exact: true }).click();
	await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
	await rotation
		.getByLabel('Confirm the server name for credential rotation')
		.fill('Hosting test host');
	await rotation.getByRole('combobox', { name: 'Service restarts', exact: true }).click();
	await page
		.getByRole('option', { name: 'I approve restarting CrowdSec and Traefik', exact: true })
		.click();
	for (const completed of [before + 5, before + 6]) {
		await rotation.getByRole('button', { name: 'Rotate bouncer key', exact: true }).click();
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(completed, {
			timeout: 120000,
		});
	}
	await page.goto(`${siteUrl}/security`);
	await expect(page.getByText('attached', { exact: true })).toBeVisible({ timeout: 30000 });
	await page.reload();
	await expect(page.getByText('Standard', { exact: true }).first()).toBeVisible();
	const blocked = await page.request.get(
		'http://127.0.0.1:18080/syscraft-disposable-browser-test.env',
		{ headers: { Host: 'browser-wordpress.localhost' }, maxRedirects: 0 },
	);
	expect(blocked.status()).toBe(403);
	const legitimate = await page.request.get('http://127.0.0.1:18080/wp-login.php', {
		headers: { Host: 'browser-wordpress.localhost:8080' },
		maxRedirects: 0,
	});
	expect(legitimate.status()).toBe(200);

	await page.goto('/security/alerts');
	await expect(
		page.getByRole('heading', { name: 'Recent CrowdSec alerts', exact: true }),
	).toBeVisible();
	await page
		.getByRole('textbox', { name: 'Search alerts by server, scenario or source' })
		.fill('192.0.2.77');
	await expect(page.getByRole('cell', { name: '192.0.2.77', exact: true })).toBeVisible();
	await page.goto('/security/activity');
	await expect(
		page.getByRole('heading', { name: 'Security event history', exact: true }),
	).toBeVisible();
	await page.goto('/notifications');
	await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
	await page.goto(siteUrl);
}
