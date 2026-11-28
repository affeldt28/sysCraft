import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test.skip(process.env.SYSCRAFT_TEST_BROWSER_HOSTING === '1', 'Uses the Docker API simulator');

test('protects external resources and deploys managed containers through persistent operations', async ({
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
	await page.getByRole('button', { name: 'Follow logs', exact: true }).click();
	await expect(page.getByText(/Isolated integration fixture is ready/)).toBeVisible();

	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	for (const [kind, name] of [
		['images', 'test/app:1'],
		['volumes', 'e2e-data'],
		['networks', 'e2e-network'],
	] as const) {
		await page.goto(`/containers/${kind}`);
		await page
			.getByLabel(kind === 'images' ? 'Image reference' : 'Resource name', { exact: true })
			.fill(name);
		const dispatch = page.waitForRequest((request) => request.method() === 'POST');
		await page
			.getByRole('button', { name: kind === 'images' ? 'Pull image' : 'Create', exact: true })
			.click();
		const submitted = await dispatch;
		if (kind === 'images') {
			const denied = await page.request.post(submitted.url(), {
				headers: {
					...submitted.headers(),
					origin: 'https://untrusted.example',
					'sec-fetch-site': 'cross-site',
				},
				data: submitted.postDataBuffer() ?? undefined,
			});
			expect(denied.status()).toBe(403);
		}
		await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(
			kind === 'images' ? 1 : kind === 'volumes' ? 2 : 3,
			{ timeout: 30000 },
		);
	}
	await page.goto('/containers/new');
	await page.getByRole('combobox', { name: 'Target server' }).click();
	await page.getByRole('option', { name: /E2E host/ }).click();
	await page.getByLabel('Container name').fill('e2e-managed');
	await page.getByLabel('Image reference').fill('test/app:1');
	await page.getByRole('button', { name: 'Continue', exact: true }).click();
	await page
		.getByLabel('Environment variables', { exact: true })
		.fill('TEST_SECRET=private-deployment-value');
	await page.getByRole('button', { name: 'Continue', exact: true }).click();
	await page.getByRole('checkbox', { name: 'e2e-data', exact: true }).check();
	await page.getByRole('checkbox', { name: 'e2e-network', exact: true }).check();
	await page.getByRole('button', { name: 'Continue', exact: true }).click();
	await page.getByRole('button', { name: 'Continue', exact: true }).click();
	await expect(page.getByText('Deploy e2e-managed on E2E host')).toBeVisible();
	await page.getByRole('button', { name: 'Deploy container', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toBeVisible({
		timeout: 30000,
	});
	await page.getByRole('link', { name: 'View container', exact: true }).click();
	await expect(
		page.getByRole('heading', { name: 'SysCraft-managed container', exact: true }),
	).toBeVisible();
	await page.getByRole('button', { name: 'stop', exact: true }).click();
	await page.getByRole('button', { name: 'Confirm operation', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(2, {
		timeout: 30000,
	});
	await page.reload();
	await page.getByRole('button', { name: 'delete', exact: true }).click();
	await page.getByRole('button', { name: 'Confirm operation', exact: true }).click();
	await expect(page.getByText('Succeeded · 100%', { exact: true })).toHaveCount(3, {
		timeout: 30000,
	});
	await page.goto('/containers/volumes');
	await expect(page.getByRole('button', { name: 'e2e-data', exact: true })).toBeVisible();
	if (process.env.SYSCRAFT_TEST_AGENT_PID_FILE) {
		const pid = Number(await readFile(process.env.SYSCRAFT_TEST_AGENT_PID_FILE, 'utf8'));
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
		.fill('SysCraft Integration');
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Application name', exact: true })).toHaveValue(
		'SysCraft Integration',
	);
	await page.getByRole('button', { name: 'Sign out', exact: true }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.goto('/containers');
	await expect(page).toHaveURL(/\/login$/);
});
