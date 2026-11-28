import { expect, test } from '@playwright/test';

test.skip(
	process.env.SYSCRAFT_TEST_BROWSER_HOSTING !== '1',
	'Requires disposable Linux agent and real database engines',
);
test('manages PostgreSQL databases, roles, permissions, rotation and guarded deletion', async ({
	page,
}) => {
	test.setTimeout(480000);
	page.setDefaultTimeout(15000);
	await page.goto('/login');
	await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
	await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	await page.goto('/servers/new');
	await page
		.getByRole('textbox', { name: 'Display name', exact: true })
		.fill('Hosting test host');
	await page.getByRole('textbox', { name: 'Hostname', exact: true }).fill('hosting-test.local');
	await page.getByRole('button', { name: 'Register server', exact: true }).click();
	await expect(page.getByRole('link', { name: 'Hosting test host', exact: true })).toBeVisible();
	await page.goto('/databases/instances/new');
	await page
		.getByRole('textbox', { name: 'Display name', exact: true })
		.fill('Browser PostgreSQL');
	await page.getByRole('combobox', { name: 'Engine', exact: true }).click();
	await page.getByRole('option', { name: 'postgres', exact: true }).click();
	await page.getByRole('combobox', { name: 'Target server', exact: true }).click();
	await page.getByRole('option', { name: 'Hosting test host', exact: true }).click();
	await page.getByRole('button', { name: 'Deploy instance', exact: true }).click();
	await expect(
		page.getByRole('heading', { name: 'Browser PostgreSQL', exact: true }),
	).toBeVisible();
	const instanceUrl = page.url();
	await expect(
		page
			.getByText('Succeeded · 100%', { exact: true })
			.or(page.getByText(/^(Failed|Interrupted) ·/)),
	).toBeVisible({ timeout: 240000 });
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(1, {
		timeout: 5000,
	});
	await page.getByRole('textbox', { name: 'Username', exact: true }).fill('browser_owner');
	await page.getByRole('button', { name: 'Create user', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(2, {
		timeout: 30000,
	});
	await page.goto('/databases/new');
	await page.getByRole('combobox', { name: 'Engine', exact: true }).click();
	await page.getByRole('option', { name: 'postgres', exact: true }).click();
	await page.getByRole('combobox', { name: 'Instance', exact: true }).click();
	await page
		.getByRole('option', { name: 'Browser PostgreSQL · Hosting test host', exact: true })
		.click();
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await page
		.getByRole('textbox', { name: 'Database name', exact: true })
		.fill('browser_application');
	await page.getByRole('combobox', { name: 'Owner role', exact: true }).click();
	await page.getByRole('option', { name: 'browser_owner', exact: true }).click();
	await page.getByRole('button', { name: 'Review', exact: true }).click();
	await page.getByRole('button', { name: 'Create database', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(3, {
		timeout: 30000,
	});
	await page.goto(instanceUrl);
	await page.getByRole('link', { name: 'browser_application', exact: true }).click();
	await expect(
		page.getByRole('heading', { name: 'browser_application', exact: true }),
	).toBeVisible();
	const databaseUrl = page.url();
	await expect(page.getByText('Private Docker network', { exact: false })).toBeVisible();
	await page.getByRole('combobox', { name: 'Application user', exact: true }).click();
	await page.getByRole('option', { name: 'browser_owner', exact: true }).click();
	await page.getByRole('combobox', { name: 'Permissions', exact: true }).click();
	await page.getByRole('option', { name: 'application_owner', exact: true }).click();
	await page.getByRole('button', { name: 'Apply permissions', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(4, {
		timeout: 30000,
	});
	await page.getByRole('button', { name: 'Rotate password', exact: true }).click();
	await page
		.getByRole('textbox', { name: 'Type Browser PostgreSQL to confirm', exact: true })
		.fill('wrong');
	await page.getByRole('button', { name: 'Confirm operation', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('Instance name does not match');
	await page
		.getByRole('textbox', { name: 'Type Browser PostgreSQL to confirm', exact: true })
		.fill('Browser PostgreSQL');
	await page.getByRole('button', { name: 'Confirm operation', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(5, {
		timeout: 30000,
	});
	await page.goto(databaseUrl);
	await page.getByRole('button', { name: 'Review deletion', exact: true }).click();
	await page
		.getByRole('textbox', { name: 'Type browser_application to confirm', exact: true })
		.fill('browser_application');
	await page.getByRole('button', { name: 'Confirm operation', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Confirm operation', exact: true })).toHaveCount(
		0,
	);
	await page.goto(instanceUrl);
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(6, {
		timeout: 30000,
	});
	await expect(page.getByRole('link', { name: 'browser_application', exact: true })).toHaveCount(
		0,
	);
});
