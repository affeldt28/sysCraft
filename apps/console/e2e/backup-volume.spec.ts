import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { expect, test } from '@playwright/test';

test.skip(
	process.env.SYSCRAFT_TEST_BACKUP_VOLUME !== '1' || !process.env.SYSCRAFT_RESTIC_BIN,
	'Requires a disposable Docker engine and pinned Restic executable',
);

function docker(args: string[]) {
	const result = spawnSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
		timeout: 60000,
	});
	assert.equal(result.status, 0, result.stderr.toString());
	return result.stdout.toString().trim();
}

test('tests an isolated volume restore and creates a verified new volume', async ({
	page,
}, info) => {
	test.setTimeout(360000);
	const host = 'Volume recovery fixture';
	const repository = 'Volume recovery repository';
	const policy = 'Volume recovery policy';
	const source = 'syscraft-restore-fixture';
	const target = 'syscraft-restored-fixture';
	await page.goto('/login');
	await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
	await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

	await page.goto('/servers/new');
	await page.getByRole('textbox', { name: 'Display name', exact: true }).fill(host);
	await page.getByRole('textbox', { name: 'Hostname', exact: true }).fill('volume-recovery.test');
	await page.getByRole('button', { name: 'Register server', exact: true }).click();
	const servers = page.getByRole('table').filter({
		has: page.getByRole('columnheader', { name: 'Last successful connection' }),
	});
	await expect(servers.getByRole('link', { name: host, exact: true })).toBeVisible();

	await page.goto('/containers/volumes');
	await page.getByRole('combobox', { name: 'Resource server' }).click();
	await page.getByRole('option', { name: host, exact: true }).click();
	await page.getByRole('textbox', { name: 'Resource name' }).fill(source);
	await page.getByRole('button', { name: 'Create', exact: true }).click();
	await expect(
		page.getByRole('row').filter({ hasText: source }).filter({ hasText: 'Managed' }),
	).toBeVisible({ timeout: 45000 });
	docker([
		'run',
		'--rm',
		'--network',
		'none',
		'--mount',
		`type=volume,src=${source},dst=/fixture`,
		'busybox:1.37.0',
		'sh',
		'-ec',
		'printf volume-proof >/fixture/proof.txt; chmod 640 /fixture/proof.txt; chown 123:456 /fixture/proof.txt',
	]);

	await page.goto('/backups/storage');
	await page.getByRole('textbox', { name: 'Repository name', exact: true }).fill(repository);
	await page.getByRole('combobox', { name: 'Server', exact: true }).click();
	await page.getByRole('option', { name: host, exact: true }).click();
	await page.getByRole('button', { name: 'Initialize encrypted repository' }).click();
	await expect(page.getByRole('row').filter({ hasText: repository })).toContainText('ready', {
		timeout: 45000,
	});

	await page.goto('/backups/schedules');
	await page.getByRole('textbox', { name: 'Policy name', exact: true }).fill(policy);
	await page.getByRole('combobox', { name: 'Repository', exact: true }).click();
	await page.getByRole('option', { name: `${repository} · ${host}`, exact: true }).click();
	await page.getByRole('combobox', { name: 'Source resource', exact: true }).click();
	await page.getByRole('option', { name: `${source} · volume`, exact: true }).click();
	await page.getByRole('spinbutton', { name: 'Keep last', exact: true }).fill('1');
	for (const period of ['daily', 'weekly', 'monthly', 'yearly']) {
		await page.getByRole('spinbutton', { name: `Keep ${period}`, exact: true }).fill('0');
	}
	await page.getByRole('button', { name: 'Save backup policy' }).click();
	await page.getByRole('button', { name: `Actions for ${policy}`, exact: true }).click();
	await page.getByRole('menuitem', { name: 'Back up now', exact: true }).click();
	await page
		.getByRole('textbox', { name: `Type ${policy} to confirm`, exact: true })
		.fill(policy);
	await page.getByRole('button', { name: 'Start backup', exact: true }).click();
	const snapshot = page
		.getByRole('row')
		.filter({ hasText: source })
		.getByRole('link', { name: /^[a-f0-9]{12}$/ });
	await expect(snapshot).toBeVisible({ timeout: 60000 });
	const originalSnapshot = (await snapshot.innerText()).trim();
	await snapshot.click();

	const verified = page.getByText('Resource restored and verified', { exact: true });
	await page.getByRole('button', { name: 'Queue volume restore test' }).click();
	await expect(verified).toHaveCount(1, { timeout: 60000 });
	for (const theme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		const button = page.getByRole('button', { name: 'Queue volume restore test' });
		await button.scrollIntoViewIfNeeded();
		await button.focus();
		await expect(button).toBeFocused();
		await page.screenshot({ path: info.outputPath(`volume-restore-${theme}.png`) });
	}
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.getByRole('textbox', { name: 'New volume name' }).fill(target);
	await page.getByRole('button', { name: 'Queue volume restore', exact: true }).click();
	await expect(verified).toHaveCount(2, { timeout: 60000 });
	await page.getByRole('textbox', { name: 'Existing volume name', exact: true }).fill(target);
	await page
		.getByRole('textbox', { name: 'Retype the existing volume name', exact: true })
		.fill('different-volume');
	await page
		.getByRole('combobox', { name: 'Overwrite and service downtime', exact: true })
		.click();
	await page
		.getByRole('option', { name: /I accept that the target contents will be replaced/ })
		.click();
	await page.getByRole('button', { name: 'Queue volume overwrite', exact: true }).click();
	await expect(
		page.getByText('Retype the target name and acknowledge overwrite and downtime.'),
	).toBeVisible();
	await expect(verified).toHaveCount(2);
	for (const theme of ['light', 'dark'] as const) {
		await page.setViewportSize({ width: 390, height: 844 });
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		const confirm = page.getByRole('textbox', {
			name: 'Retype the existing volume name',
			exact: true,
		});
		await confirm.scrollIntoViewIfNeeded();
		await confirm.press('Tab');
		await page.screenshot({ path: info.outputPath(`volume-overwrite-${theme}.png`) });
	}
	await page.setViewportSize({ width: 1280, height: 800 });
	docker([
		'run',
		'--rm',
		'--network',
		'none',
		'--mount',
		`type=volume,src=${target},dst=/fixture`,
		'busybox:1.37.0',
		'sh',
		'-ec',
		'printf previous-data >/fixture/previous.txt',
	]);
	await page
		.getByRole('textbox', { name: 'Retype the existing volume name', exact: true })
		.fill(target);
	await page.getByRole('button', { name: 'Queue volume overwrite', exact: true }).click();
	await expect(verified).toHaveCount(3, { timeout: 60000 });
	const rollback = page.getByRole('cell', { name: /^syscraft-rollback-[a-f0-9-]{36}$/ });
	await expect(rollback).toBeVisible();
	assert.equal(
		docker([
			'run',
			'--rm',
			'--network',
			'none',
			'--mount',
			`type=volume,src=${await rollback.innerText()},dst=/fixture,readonly`,
			'busybox:1.37.0',
			'cat',
			'/fixture/previous.txt',
		]),
		'previous-data',
	);
	await page.goto('/backups/schedules');
	await page.getByRole('button', { name: `Actions for ${policy}`, exact: true }).click();
	await page.getByRole('menuitem', { name: 'Back up now', exact: true }).click();
	await page
		.getByRole('textbox', { name: `Type ${policy} to confirm`, exact: true })
		.fill(policy);
	await page.getByRole('button', { name: 'Start backup', exact: true }).click();
	await expect(snapshot).toHaveCount(2, { timeout: 60000 });
	await page.goto('/backups/storage');
	await page.getByRole('button', { name: 'Check repository', exact: true }).click();
	await expect(page.getByRole('row').filter({ hasText: repository })).toContainText('checked', {
		timeout: 60000,
	});
	const retention = page.getByRole('combobox', { name: 'Retention policy', exact: true });
	await retention.click();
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
	await page
		.getByRole('textbox', { name: `Type ${repository} to approve pruning`, exact: true })
		.fill(repository);
	await page.getByRole('button', { name: 'Prune repository', exact: true }).click();
	const prune = page.getByRole('progressbar', { name: 'backup_repository_prune progress' });
	await expect(prune.locator('..').getByText('Succeeded · 100%', { exact: true })).toBeVisible({
		timeout: 60000,
	});
	await page.goto('/backups/schedules');
	await expect(snapshot).toHaveCount(1, { timeout: 60000 });
	await expect(page.getByRole('link', { name: originalSnapshot, exact: true })).toHaveCount(0);
	await snapshot.click();
	await page.getByRole('button', { name: 'Verify snapshot files', exact: true }).click();
	await expect(page.getByText('Files restored and verified', { exact: true })).toBeVisible({
		timeout: 60000,
	});
	await page.getByRole('textbox', { name: 'New volume name' }).fill(target);
	await page.getByRole('button', { name: 'Queue volume restore', exact: true }).click();
	await expect(page.getByRole('cell', { name: 'Failed', exact: true })).toBeVisible({
		timeout: 60000,
	});
	assert.equal(
		docker([
			'run',
			'--rm',
			'--network',
			'none',
			'--mount',
			`type=volume,src=${target},dst=/fixture,readonly`,
			'busybox:1.37.0',
			'sh',
			'-ec',
			'cat /fixture/proof.txt; stat -c " %a %u %g" /fixture/proof.txt',
		]),
		'volume-proof 640 123 456',
	);
});
