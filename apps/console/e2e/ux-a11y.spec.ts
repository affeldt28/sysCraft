import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type BrowserContext, expect, test } from '@playwright/test';

test.skip(
	process.env.SYSCRAFT_TEST_BROWSER_HOSTING === '1',
	'Runs against the standard full-stack E2E server fixture',
);

let cookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

test.beforeAll(async ({ browser }) => {
	const context = await browser.newContext();
	const page = await context.newPage();
	await page.goto('/login');
	await page.getByLabel('Email', { exact: true }).fill('e2e@example.test');
	await page.getByLabel('Password', { exact: true }).fill('isolated-e2e-password-123!');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	cookies = await context.cookies();
	await context.close();
});

test('UX workflows: Overview controls, sidebar active state, breadcrumbs, Cmd+K palette, Settings sections, and server conflict feedback', async ({
	page,
}) => {
	const pageErrors: string[] = [];
	page.on('pageerror', (err) => pageErrors.push(err.message));

	await page.context().addCookies(cookies);
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

	// Breadcrumbs omit redundant "Home / Overview" on root Overview page.
	const breadcrumbNav = page.locator('header nav');
	await expect(breadcrumbNav.getByText('Overview', { exact: true })).toBeVisible();
	await expect(breadcrumbNav.getByRole('link', { name: 'Home', exact: true })).toHaveCount(0);

	// Overview quick actions & manual refresh button.
	const refreshButton = page.getByRole('button', { name: /^(Refresh|Refreshing…)$/ });
	await expect(refreshButton).toBeVisible();
	await expect(page.getByRole('link', { name: 'Add website', exact: true })).toHaveAttribute(
		'href',
		'/websites/new',
	);
	await expect(page.getByRole('link', { name: 'Deploy container', exact: true })).toHaveAttribute(
		'href',
		'/containers/new',
	);
	await refreshButton.click();
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

	// Unified /servers table and duplicate endpoint registration conflict handling.
	await page.goto('/servers');
	await expect(page.getByRole('heading', { name: 'Servers', exact: true })).toBeVisible();
	const serverLinks = page.locator('main table tbody a[href^="/servers/"]');
	const noServers = page.getByRole('heading', { name: 'No results found', exact: true });
	await expect(serverLinks.first().or(noServers)).toBeVisible({ timeout: 15000 });
	if ((await serverLinks.count()) === 0) {
		await page.goto('/servers/new');
		await page.getByRole('textbox', { name: 'Display name', exact: true }).fill('UX E2E Host');
		await page.getByRole('textbox', { name: 'Hostname', exact: true }).fill('ux-e2e.local');
		await page.getByRole('button', { name: 'Register server', exact: true }).click();
		await expect(page).toHaveURL(/\/servers$/);
		await expect(page.getByRole('link', { name: 'UX E2E Host', exact: true })).toHaveCount(1);
	}
	await expect(page.locator('main h2', { hasText: 'Fleet overview' })).toHaveCount(0);

	// Re-registering the same enrolled connection yields conflict feedback rather than internal error.
	await page.goto('/servers/new');
	await page
		.getByRole('textbox', { name: 'Display name', exact: true })
		.fill('Duplicate E2E Host');
	await page.getByRole('textbox', { name: 'Hostname', exact: true }).fill('dup-e2e.local');
	await page.getByRole('button', { name: 'Register server', exact: true }).click();
	const alert = page.locator('main [role="alert"]').first();
	await expect(alert).toBeVisible();
	await expect(alert).toContainText(/conflict/i);
	await expect(alert).not.toContainText(/internal error/i);

	// Sidebar active matching highlights strictly one item (Users & Roles, not Settings).
	await page.getByRole('link', { name: 'Users & Roles', exact: true }).first().click();
	await expect(page).toHaveURL(/\/settings\/users$/);
	await expect(page.getByRole('heading', { name: 'Users & Roles', exact: true })).toBeVisible();
	const activeNavLinks = page.locator('nav[aria-label="Main navigation"] a[aria-current="page"]');
	await expect(activeNavLinks).toHaveCount(1);
	await expect(activeNavLinks.first()).toHaveText(/Users & Roles/);

	await page.getByRole('link', { name: 'Settings', exact: true }).first().click();
	await expect(page).toHaveURL(/\/settings$/);
	await expect(activeNavLinks).toHaveCount(1);
	await expect(activeNavLinks.first()).toHaveText(/Settings/);

	// Global search (Ctrl+K / Cmd+K): open, filter, Enter navigation, clear query on close, ArrowDown + Escape.
	await page.keyboard.press('Control+k');
	const searchDialog = page.getByRole('dialog', { name: 'Search workspace' });
	await expect(searchDialog).toBeVisible();
	const searchInput = page.getByRole('textbox', { name: 'Search pages', exact: true });
	await expect(searchInput).toBeFocused();
	await searchInput.fill('Appearance');
	await expect(searchDialog.getByRole('option', { name: /Appearance & themes/ })).toBeVisible();
	await searchInput.press('Enter');
	await expect(page).toHaveURL(/\/settings\/appearance$/);
	await expect(searchDialog).toHaveCount(0);

	// Reopening resets previous query cleanly; ArrowDown moves highlight; Escape closes & restores focus.
	const searchTrigger = page.getByRole('button', { name: 'Open global search', exact: true });
	await searchTrigger.focus();
	await page.keyboard.press('Control+k');
	await expect(searchDialog).toBeVisible();
	await expect(searchInput).toHaveValue('');
	await searchInput.press('ArrowDown');
	await expect(searchDialog.locator('[role="option"][aria-selected="true"]')).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(searchDialog).toHaveCount(0);
	await expect(searchTrigger).toBeFocused();

	// Section-aware Settings routes render distinct sections.
	await page.goto('/settings');
	await expect(
		page.getByRole('heading', { name: 'Application settings', exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole('textbox', { name: 'Application name', exact: true }),
	).toBeVisible();

	await page.goto('/settings/appearance');
	await expect(
		page.getByRole('heading', { name: 'Appearance', exact: true, level: 1 }),
	).toBeVisible();
	await expect(page.getByRole('combobox', { name: 'Theme preference' })).toBeVisible();

	await page.goto('/settings/account');
	await expect(
		page.getByRole('heading', { name: 'Account & session', exact: true }),
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Application name', exact: true })).toHaveCount(
		0,
	);

	await page.goto('/settings/api');
	await expect(
		page.getByRole('heading', { name: 'Integrations & API', exact: true }),
	).toBeVisible();

	await page.goto('/settings/advanced');
	await expect(
		page.getByRole('heading', { name: 'Advanced settings', exact: true }),
	).toBeVisible();
	await expect(page.getByRole('link', { name: 'Servers & fleet', exact: true })).toBeVisible();

	expect(pageErrors).toEqual([]);
});

test('Responsive layouts (320px–1920px), light/dark themes, reduced motion, and WCAG 2.2 AA structural checks', async ({
	page,
}) => {
	test.setTimeout(180_000);
	const captureDir =
		process.env.SYSCRAFT_CAPTURE_REVIEW === '1'
			? resolve(import.meta.dirname, '../../../docs/brand/review/quality-review')
			: null;
	if (captureDir) await mkdir(captureDir, { recursive: true });

	await page.context().addCookies(cookies);
	const routes = [
		{ name: 'overview', path: '/', heading: 'Overview' },
		{ name: 'servers', path: '/servers', heading: 'Servers' },
		{ name: 'settings-appearance', path: '/settings/appearance', heading: 'Appearance' },
		{ name: 'settings-users', path: '/settings/users', heading: 'Users & Roles' },
		{ name: 'databases', path: '/databases', heading: 'Databases' },
	] as const;
	const widths = [320, 375, 768, 1024, 1280, 1440, 1920] as const;

	for (const theme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
		await page.goto('/settings/appearance');
		await page.getByRole('combobox', { name: 'Theme preference' }).selectOption(theme);
		await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^$/);

		for (const route of routes) {
			await page.goto(route.path);
			await expect(
				page.getByRole('heading', { name: route.heading, exact: true, level: 1 }),
			).toBeVisible();

			for (const width of widths) {
				await page.setViewportSize({ width, height: 900 });
				const audit = await page.evaluate(() => {
					const mains = document.querySelectorAll('main').length;
					const h1 = document.querySelector('h1')?.textContent?.trim() ?? '';
					const activeNav = document.querySelectorAll(
						'nav[aria-label="Main navigation"] a[aria-current="page"]',
					).length;
					const primary = getComputedStyle(document.documentElement)
						.getPropertyValue('--primary')
						.trim()
						.toLowerCase();
					const overflow = document.documentElement.scrollWidth > window.innerWidth;

					const unnamedControls: string[] = [];
					for (const el of document.querySelectorAll<HTMLElement>('button, a[href]')) {
						const style = getComputedStyle(el);
						if (style.display === 'none' || style.visibility === 'hidden') continue;
						const rect = el.getBoundingClientRect();
						if (rect.width === 0 && rect.height === 0) continue;
						const text = (
							el.textContent ||
							el.getAttribute('aria-label') ||
							el.getAttribute('title') ||
							el.querySelector('img')?.getAttribute('alt') ||
							''
						).trim();
						if (!text) unnamedControls.push(el.outerHTML.slice(0, 80));
					}

					const unlabeledInputs: string[] = [];
					for (const el of document.querySelectorAll<
						HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
					>('main input, main select, main textarea')) {
						if (el.type === 'hidden' || el.className.includes('sr-only')) continue;
						const style = getComputedStyle(el);
						if (style.display === 'none' || style.visibility === 'hidden') continue;
						const hasLabel =
							(el.labels && el.labels.length > 0) ||
							Boolean(el.getAttribute('aria-label')?.trim()) ||
							Boolean(el.getAttribute('aria-labelledby')?.trim()) ||
							Boolean(el.closest('label'));
						if (!hasLabel) unlabeledInputs.push(el.outerHTML.slice(0, 80));
					}

					return {
						mains,
						hasH1: h1.length > 0,
						activeNav,
						primary,
						overflow,
						unnamedControls,
						unlabeledInputs,
					};
				});

				expect(audit, `${route.path} at ${width}px (${theme})`).toEqual({
					mains: 1,
					hasH1: true,
					activeNav: 1,
					primary: '#d91a8c',
					overflow: false,
					unnamedControls: [],
					unlabeledInputs: [],
				});

				if (captureDir && (width === 1440 || width === 375)) {
					await page.screenshot({
						path: resolve(captureDir, `${route.name}-${width}px-${theme}.png`),
						fullPage: true,
					});
				}
			}
		}
	}
});
