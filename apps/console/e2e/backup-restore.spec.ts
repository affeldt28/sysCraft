import { expect, test } from '@playwright/test';

test.skip(!process.env.SYSCRAFT_RESTIC_BIN, 'Requires the isolated Restic executable');

test('captures a real backup and verifies its restored files', async ({ page }, testInfo) => {
	test.setTimeout(300_000);
	page.setDefaultTimeout(15000);
	await page.goto('/login');
	await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
	await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

	const host = 'Restore test host';
	await page.goto('/servers');
	const registered = page.getByRole('link', { name: host, exact: true });
	const empty = page.getByRole('heading', { name: 'No results found', exact: true });
	await expect(registered.or(empty)).toBeVisible();
	if (await empty.isVisible()) {
		await page.goto('/servers/new');
		await page.getByRole('textbox', { name: 'Display name', exact: true }).fill(host);
		await page.getByRole('textbox', { name: 'Hostname', exact: true }).fill('backup-host.test');
		await page.getByRole('button', { name: 'Register server', exact: true }).click();
		await expect(page.getByRole('link', { name: host, exact: true })).toBeVisible();
	}

	const repository = 'Isolated recovery repository';
	await page.goto('/backups/storage');
	await page.getByRole('textbox', { name: 'Repository name', exact: true }).fill(repository);
	await page.getByRole('combobox', { name: 'Server', exact: true }).click();
	await page.getByRole('option', { name: host, exact: true }).click();
	await page.getByRole('button', { name: 'Initialize encrypted repository' }).click();
	await expect(page.getByRole('row').filter({ hasText: repository })).toContainText('ready', {
		timeout: 45000,
	});

	const policy = 'Recovery verification fixture';
	await page.goto('/backups/schedules');
	await page.getByRole('textbox', { name: 'Policy name', exact: true }).fill(policy);
	await page.getByRole('combobox', { name: 'Repository', exact: true }).click();
	await page.getByRole('option', { name: `${repository} · ${host}` }).click();
	await page.getByRole('combobox', { name: 'Source resource', exact: true }).click();
	await page.getByRole('option', { name: `${host} · configuration` }).click();
	await page.getByRole('spinbutton', { name: 'Keep last', exact: true }).fill('1');
	for (const interval of ['daily', 'weekly', 'monthly', 'yearly']) {
		await page.getByRole('spinbutton', { name: `Keep ${interval}`, exact: true }).fill('0');
	}
	await page.getByRole('button', { name: 'Save backup policy' }).click();
	async function startBackup() {
		await page.getByRole('button', { name: `Actions for ${policy}`, exact: true }).click();
		await page.getByRole('menuitem', { name: 'Back up now', exact: true }).click();
		await page
			.getByRole('textbox', { name: `Type ${policy} to confirm`, exact: true })
			.fill(policy);
		await page.getByRole('button', { name: 'Start backup', exact: true }).click();
	}
	await startBackup();
	const snapshot = page.getByRole('link', { name: /^[a-f0-9]{12}$/ });
	await expect(snapshot).toBeVisible({ timeout: 60000 });
	await snapshot.click();
	await page.getByRole('button', { name: 'Verify snapshot files', exact: true }).click();
	await expect(page.getByText('Files restored and verified', { exact: true })).toBeVisible({
		timeout: 60000,
	});
	await expect(
		page.getByText('Snapshot metadata verified', { exact: true }).first(),
	).toBeVisible();

	for (const theme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^$/);
		await page
			.getByText('Files restored and verified', { exact: true })
			.scrollIntoViewIfNeeded();
		await page.screenshot({ path: testInfo.outputPath(`snapshot-restore-${theme}.png`) });
	}
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/backups/schedules');
	await startBackup();
	await expect(snapshot).toHaveCount(2, { timeout: 60000 });
	await page.goto('/backups/storage');
	await page.getByRole('combobox', { name: 'Retention policy', exact: true }).click();
	await page.getByRole('option', { name: policy, exact: true }).click();
	await page.getByRole('button', { name: 'Preview retention', exact: true }).click();
	await expect(page.getByText(`${policy} · 1 snapshots eligible`, { exact: true })).toBeVisible({
		timeout: 60000,
	});
	await page
		.getByRole('textbox', { name: `Type ${repository} to confirm`, exact: true })
		.fill(repository);
	await page.getByRole('button', { name: 'Forget reviewed snapshots', exact: true }).click();
	await expect(page.getByText('Applied', { exact: true })).toBeVisible({ timeout: 60000 });
	await expect(snapshot).toHaveCount(1);
	await page
		.getByRole('textbox', { name: `Type ${repository} to approve pruning`, exact: true })
		.fill(repository);
	await page.getByRole('button', { name: 'Prune repository', exact: true }).click();
	const prune = page
		.getByText(`${repository} · backup repository prune`, { exact: true })
		.locator('..');
	await expect(prune.getByText('Succeeded · 100%', { exact: true })).toBeVisible({
		timeout: 60000,
	});
});
