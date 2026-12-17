import { expect, test } from '@playwright/test';

test.skip(
	process.env.SYSCRAFT_TEST_BROWSER_HOSTING === '1',
	'Runs against the standard full-stack E2E server fixture',
);

test('manages Phase 12 Git deployments, environments, files, maintenance, and notifications', async ({
	page,
}) => {
	const consoleErrors: string[] = [];
	page.on('pageerror', (err) => consoleErrors.push(err.message));

	await page.goto('/login');
	await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
	await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

	// Sidebar includes Phase 12 maintenance navigation.
	await expect(
		page.getByRole('link', { name: 'Maintenance', exact: true }).first(),
	).toBeVisible();

	// Reuse an existing server if one is already registered on the local enrollment, or register one cleanly.
	await page.getByRole('link', { name: 'Servers', exact: true }).first().click();
	await expect(page.getByRole('heading', { name: 'Servers', exact: true })).toBeVisible();
	const serverTableLinks = page.locator('table tbody a[href^="/servers/"]');
	const noResults = page.getByRole('heading', { name: 'No results found', exact: true });
	await expect(serverTableLinks.first().or(noResults)).toBeVisible({ timeout: 15000 });
	let targetServerName = 'Phase 12 E2E host';
	if ((await serverTableLinks.count()) > 0) {
		targetServerName =
			((await serverTableLinks.first().textContent()) ?? '').trim() || targetServerName;
	} else {
		await page.getByRole('link', { name: 'Register server', exact: true }).first().click();
		await expect(
			page.getByRole('textbox', { name: 'Display name', exact: true }),
		).toBeVisible();
		await page
			.getByRole('textbox', { name: 'Display name', exact: true })
			.fill('Phase 12 E2E host');
		await page
			.getByRole('textbox', { name: 'Hostname', exact: true })
			.fill('phase12-e2e.local');
		await page.getByRole('button', { name: 'Register server', exact: true }).click();
		await expect(
			page.getByRole('link', { name: 'Phase 12 E2E host', exact: true }),
		).toBeVisible();
	}

	// 1. Git credentials and Git application creation (/websites/new/deployments)
	const secretToken = 'glpat-phase12-e2e-secret-999';
	await page.getByRole('link', { name: 'Websites & Domains', exact: true }).first().click();
	await page.getByRole('link', { name: 'Add website', exact: true }).first().click();
	await page.getByRole('link', { name: /Git Repository/i }).click();
	await expect(page.getByRole('heading', { name: 'Git Deployments', exact: true })).toBeVisible();
	await expect(
		page
			.getByText('Phase 12 Deploy Token', { exact: true })
			.first()
			.or(page.getByText('No repository credentials configured.', { exact: true })),
	).toBeVisible();

	const credNameInput = page.getByLabel('Credential name', { exact: true });
	await credNameInput.fill('Phase 12 Deploy Token');
	await expect(credNameInput).toHaveValue('Phase 12 Deploy Token');
	await page.getByLabel('Username (optional)', { exact: true }).fill('deploy-bot');
	await page.getByLabel('Access token', { exact: true }).fill(secretToken);
	await page.getByRole('button', { name: 'Save encrypted credential', exact: true }).click();
	await expect(page.getByText('Phase 12 Deploy Token', { exact: true }).first()).toBeVisible();
	await expect(page.getByText(secretToken)).toHaveCount(0);

	await page.getByLabel('Application name', { exact: true }).fill('phase12-docs');
	await page.getByLabel('Domain', { exact: true }).fill('phase12-docs.example.test');
	await page.getByRole('combobox', { name: 'Target server', exact: true }).click();
	await page.getByRole('option', { name: new RegExp(targetServerName) }).click();
	await page
		.getByLabel('Repository URL (HTTPS or SSH)', { exact: true })
		.fill('https://git.example.org/org/phase12-docs.git');
	await page.getByRole('button', { name: 'Create & deploy', exact: true }).click();

	const siteDeploymentsLink = page
		.getByRole('link', { name: /phase12-docs \(phase12-docs\.example\.test\)/ })
		.first();
	await expect(siteDeploymentsLink).toBeVisible();

	// Clean up test Git credential
	await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
	await expect(page.getByText('Phase 12 Deploy Token', { exact: true })).toHaveCount(0);

	// 2. Website deployment history & build log modal
	await siteDeploymentsLink.click();
	await expect(page.getByRole('heading', { name: /phase12-docs · Deployments/ })).toBeVisible();
	await page.getByRole('button', { name: 'Build logs', exact: true }).first().click();
	await expect(
		page.getByRole('heading', { name: 'Deployment build logs', exact: true }),
	).toBeVisible();
	await page.getByRole('button', { name: 'Close', exact: true }).click();

	// 3. Application environments & encrypted secret masking
	await page.getByRole('link', { name: 'Environments', exact: true }).first().click();
	await expect(page.getByRole('heading', { name: /phase12-docs · Environments/ })).toBeVisible();
	await page.getByRole('button', { name: 'Save environment settings', exact: true }).click();
	await expect(page.getByText(/require applying and restarting/)).toBeVisible();

	const envSecret = 'sk_live_phase12_secret_value_123';
	await page.getByLabel('Key (uppercase identifier)', { exact: true }).fill('STRIPE_API_KEY');
	await page.getByLabel('Value', { exact: true }).fill(envSecret);
	await page.getByLabel('Encrypt as secret (never returned in API responses or logs)').check();
	await page.getByRole('button', { name: 'Save variable', exact: true }).click();
	await expect(page.getByText('STRIPE_API_KEY', { exact: true }).first()).toBeVisible();
	await expect(page.getByText(envSecret)).toHaveCount(0);
	await expect(page.getByText(/\[Secret · /).first()).toBeVisible();

	// 4. Restricted managed website file manager
	await page.getByRole('link', { name: 'Files', exact: true }).first().click();
	await expect(page.getByRole('heading', { name: /phase12-docs · Files/ })).toBeVisible();
	await expect(page.getByRole('button', { name: '/ (site root)', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'New file', exact: true })).toBeVisible();

	// 5. Maintenance schedules, history & unified notifications
	await page.goto('/maintenance');
	await expect(
		page.getByRole('heading', { name: 'WordPress Maintenance', exact: true }),
	).toBeVisible();
	await page.goto('/maintenance/schedules');
	await expect(page.getByText('Maintenance schedules', { exact: true })).toBeVisible();
	await page.goto('/maintenance/history');
	await expect(page.getByText('Maintenance execution history', { exact: true })).toBeVisible();

	await page.goto('/notifications');
	await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
	await expect(page.getByText('Maintenance & operational alerts', { exact: true })).toBeVisible();

	expect(consoleErrors).toEqual([]);
});
