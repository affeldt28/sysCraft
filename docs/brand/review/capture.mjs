// Run only inside the isolated review container described in README.md.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../../apps/console/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const axeModule = require(process.env.SYSCRAFT_REVIEW_AXE_MODULE ?? '@axe-core/playwright');
const AxeBuilder = axeModule.default ?? axeModule;
const origin = process.env.SYSCRAFT_REVIEW_URL;
assert(origin && ['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
assert.equal(process.env.SYSCRAFT_BRAND_REVIEW, 'isolated');
const output = process.env.SYSCRAFT_REVIEW_OUTPUT ?? dirname(fileURLToPath(import.meta.url));
await mkdir(join(output, 'screenshots'), { recursive: true });
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const only = process.env.SYSCRAFT_REVIEW_ONLY;
const resume = process.env.SYSCRAFT_REVIEW_RESUME === '1';
const results = resume
	? JSON.parse(await readFile(join(output, 'audit.json'), 'utf8')).filter((row) =>
			only ? row.screen !== only : row.screen === 'setup',
		)
	: [];
const widths = ['user-menu', 'container-config-editor'].includes(only)
	? [1440, 390]
	: [1920, 1440, 1024, 768, 390];
const modes = ['light', 'dark'];
const password = process.env.SYSCRAFT_REVIEW_PASSWORD ?? 'Isolated-brand-review-password-84!';

async function inspect(page, mode, width, name) {
	if (only && name !== only) return;
	await page.evaluate(async () => {
		await document.fonts.load('700 32px "Space Grotesk"');
		await document.fonts.load('400 13px "JetBrains Mono"');
		await document.fonts.ready;
	});
	await page.waitForTimeout(200);
	const audit = await new AxeBuilder({ page })
		.withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
		.analyze();
	const layout = await page.evaluate(() => ({
		overflow: document.documentElement.scrollWidth > innerWidth,
		primary: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim(),
		headingFont: document.querySelector('h1')
			? getComputedStyle(document.querySelector('h1')).fontFamily
			: null,
		bodyFont: getComputedStyle(document.body).fontFamily,
		codeFont: document.querySelector('textarea')
			? getComputedStyle(document.querySelector('textarea')).fontFamily
			: null,
		fontsLoaded: ['Space Grotesk', 'JetBrains Mono'].every((family) =>
			[...document.fonts].some(
				(face) => face.family.includes(family) && face.status === 'loaded',
			),
		),
	}));
	const screenshot = `screenshots/${mode}-${width}-${name}.png`;
	await page.screenshot({
		path: join(output, screenshot),
		fullPage: true,
		animations: 'disabled',
	});
	results.push({
		mode,
		width,
		screen: name,
		screenshot,
		...layout,
		violations: audit.violations.map(({ id, impact, nodes }) => ({
			id,
			impact,
			nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
		})),
	});
	await writeFile(join(output, 'audit.json'), `${JSON.stringify(results, null, '\t')}\n`);
}

try {
	// First-run presentation is captured before creating the temporary account.
	if (!resume)
		for (const mode of modes)
			for (const width of widths) {
				const context = await browser.newContext({
					colorScheme: mode,
					viewport: { width, height: width === 390 ? 844 : 1080 },
					reducedMotion: 'reduce',
				});
				const page = await context.newPage();
				await page.goto(`${origin}/setup`);
				await expect(
					page.getByRole('heading', { name: 'Welcome to SysCraft' }),
				).toBeVisible();
				await expect(
					page.getByRole('button', { name: 'Create administrator', exact: true }),
				).toBeEnabled();
				await inspect(page, mode, width, 'setup');
				await context.close();
			}
	const seed = await browser.newContext();
	const setup = await seed.newPage();
	await setup.goto(`${origin}/${resume ? 'login' : 'setup'}`);
	if (!resume) await setup.getByLabel('Name', { exact: true }).fill('Review administrator');
	await setup.getByLabel('Email', { exact: true }).fill('review@example.test');
	await setup.getByLabel('Password', { exact: true }).fill(password);
	await setup
		.getByRole('button', { name: resume ? 'Sign in' : 'Create administrator', exact: true })
		.click();
	await expect(setup).toHaveURL(`${origin}/`, { timeout: 30000 });
	await setup.goto(`${origin}/servers`);
	const serverHref = await setup
		.getByRole('link', { name: 'Local development', exact: true })
		.getAttribute('href');
	assert(serverHref, 'The review must use the actual local server registration.');
	const session = await seed.storageState(); // In memory only; never save credentials/cookies.
	await seed.close();
	for (const mode of modes)
		for (const width of widths) {
			const context = await browser.newContext({
				storageState: session,
				colorScheme: mode,
				viewport: { width, height: width === 390 ? 844 : 1080 },
				reducedMotion: 'reduce',
			});
			await context.addInitScript(
				(value) => localStorage.setItem('syscraft-theme', value),
				mode,
			);
			const page = await context.newPage();
			for (const [route, name] of [
				['/', 'dashboard'],
				['/containers', 'containers'],
				['/containers/new', 'container-form'],
				[serverHref + '/metrics', 'server-metrics'],
				['/databases', 'databases'],
				['/settings/appearance', 'settings'],
				['/security', 'security'],
				['/notifications', 'notifications-page'],
				['/login', 'login'],
			]) {
				await page.goto(origin + route);
				await page.getByRole('heading', { level: 1 }).first().waitFor();
				await expect(
					page.getByRole('button', {
						name: mode === 'dark' ? 'Use light theme' : 'Use dark theme',
					}),
				).toBeEnabled();
				await inspect(page, mode, width, name);
				if ([1440, 390].includes(width) && name === 'container-form') {
					await page
						.getByRole('combobox', { name: 'Target server', exact: true })
						.click();
					await page
						.getByRole('textbox', { name: 'Search options', exact: true })
						.waitFor();
					await inspect(page, mode, width, 'container-server-options');
					await page.keyboard.press('Escape');
					if (!only || only === 'container-config-editor') {
						await page
							.getByRole('combobox', { name: 'Target server', exact: true })
							.click();
						await page.getByRole('option', { name: /Local development/ }).click();
						await page
							.getByLabel('Container name', { exact: true })
							.fill('review-preview-only');
						await page
							.getByLabel('Image reference', { exact: true })
							.fill('nginx:1.28-alpine');
						await page.getByRole('button', { name: 'Continue', exact: true }).click();
						await page.getByLabel('Environment variables', { exact: true }).waitFor();
						await inspect(page, mode, width, 'container-config-editor');
					}
				}
				if ([1440, 390].includes(width) && name === 'server-metrics') {
					const chart = page.locator('.recharts-wrapper').first();
					if (await chart.count()) {
						const box = await chart.boundingBox();
						await chart.hover({
							position: { x: box.width * 0.65, y: box.height * 0.5 },
						});
						await inspect(page, mode, width, 'metrics-tooltip');
					}
				}
			}
			await page.goto(`${origin}/`);
			await expect(
				page.getByRole('button', {
					name: mode === 'dark' ? 'Use light theme' : 'Use dark theme',
				}),
			).toBeEnabled();
			if (width < 768) {
				await page.getByRole('button', { name: 'Open navigation', exact: true }).focus();
				await page.keyboard.press('Enter');
				await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
				await inspect(page, mode, width, 'navigation-drawer');
				await page.keyboard.press('Escape');
			} else {
				await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
				await inspect(page, mode, width, 'collapsed-navigation');
				await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
			}
			await page.getByRole('button', { name: 'Open global search', exact: true }).focus();
			await page.keyboard.press('Enter');
			await expect(page.getByRole('dialog')).toBeVisible();
			await inspect(page, mode, width, 'search-dialog');
			await page.keyboard.press('Escape');
			if ([1440, 390].includes(width)) {
				if (await page.getByRole('button', { name: /^Notifications,/ }).count()) {
					await page.getByRole('button', { name: /^Notifications,/ }).click();
					await page.locator('[data-slot=notification-popover]').waitFor();
					await inspect(page, mode, width, 'notifications');
					await page.keyboard.press('Escape');
				}
				await page.getByRole('button', { name: 'Open user menu', exact: true }).click();
				await page.getByRole('menu').waitFor();
				await inspect(page, mode, width, 'user-menu');
				await page.keyboard.press('Escape');
			}
			await context.close();
		}
} finally {
	await browser.close();
}
const failures = results.filter(
	(result) => result.overflow || result.violations.length || !result.fontsLoaded,
);
process.stdout.write(
	`${results.length} rendered states captured; ${failures.length} states need review.\n`,
);
process.exitCode = failures.length ? 1 : 0;
