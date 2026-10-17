import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('protects routes and monitors an enrolled agent without lifecycle controls', async ({
	page,
}) => {
	await page.goto('/');
	await expect(page).toHaveURL(/\/login$/);
	await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
	await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Register server', exact: true }).click();
	await page.getByRole('textbox', { name: 'Display name', exact: true }).fill('E2E host');
	await page.getByRole('textbox', { name: 'Hostname', exact: true }).fill('e2e.local');
	await page.getByRole('button', { name: 'Register server', exact: true }).click();
	await expect(page.getByRole('link', { name: 'E2E host', exact: true })).toBeVisible();
	await expect(page.getByText('Connected', { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('link', { name: 'E2E host', exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Containers', exact: true }).first().click();
	await page.getByRole('link', { name: 'integration-container', exact: true }).click();
	await expect(
		page.getByRole('heading', { name: 'integration-container', exact: true }),
	).toBeVisible();
	await expect(page.getByText('TEST_SECRET=[REDACTED]', { exact: true })).toBeVisible();
	await expect(page.getByText('hidden-test-value', { exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^(Start|Stop|Restart|Delete)$/ })).toHaveCount(
		0,
	);
	await page.getByRole('link', { name: 'Logs', exact: true }).click();
	await page.getByRole('button', { name: 'Load recent logs', exact: true }).click();
	await expect(page.getByText(/Isolated integration fixture is ready/)).toBeVisible();
	if (process.env.FERRIX_TEST_AGENT_PID_FILE) {
		const pid = Number(await readFile(process.env.FERRIX_TEST_AGENT_PID_FILE, 'utf8'));
		process.kill(pid, 'SIGTERM');
		await page.goto('/servers');
		await page.reload();
		await expect(page.getByText('Unavailable', { exact: true })).toBeVisible({
			timeout: 45000,
		});
	}
	await page.goto('/settings');
	await page
		.getByRole('textbox', { name: 'Application name', exact: true })
		.fill('Ferrix Integration');
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Application name', exact: true })).toHaveValue(
		'Ferrix Integration',
	);
	await page.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.goto('/containers');
	await expect(page).toHaveURL(/\/login$/);
});
