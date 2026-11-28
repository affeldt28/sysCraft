import { type BrowserContext, expect, test } from '@playwright/test';

// Authenticate once so a viewport matrix does not exercise sign-in rate limits.
// Keep the session only in memory; production authentication stays unchanged.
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
	expect(cookies.some((cookie) => cookie.name === 'syscraft.session_token')).toBe(true);
	await context.close();
});

for (const width of [1920, 1440, 1024, 768, 390]) {
	for (const theme of ['light', 'dark'] as const) {
		test(`SysCraft identity and preferences: ${theme}, ${width}px`, async ({ page }) => {
			await page.setViewportSize({ width, height: 1000 });
			await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
			await page.goto('/login');
			const logo = page.getByRole('img', { name: 'sysCraft', exact: true }).locator('img');
			await expect(logo).toHaveCount(1);
			await expect(logo).toBeVisible();
			const content = await logo.evaluate((image) => getComputedStyle(image).content);
			if (theme === 'dark') expect(content).toContain('/brand/logo-dark.svg');
			else expect(content).toBe('normal');
			await page.context().addCookies(cookies);
			await page.goto('/');
			await expect(
				page.getByRole('heading', { name: 'Overview', exact: true }),
			).toBeVisible();
			await page.goto('/settings/appearance');
			await page.getByRole('combobox', { name: 'Theme preference' }).selectOption(theme);
			await page.reload();
			await expect(page.getByRole('combobox', { name: 'Theme preference' })).toBeEnabled();
			await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^$/);
			expect(await page.evaluate(() => localStorage.getItem('syscraft-theme'))).toBe(theme);
			const typography = await page.evaluate(async () => {
				await document.fonts.load('700 32px "Space Grotesk"');
				await document.fonts.load('400 13px "JetBrains Mono"');
				return {
					fonts: ['Space Grotesk', 'JetBrains Mono'].every((family) =>
						[...document.fonts].some(
							(face) => face.family.includes(family) && face.status === 'loaded',
						),
					),
					primary: getComputedStyle(document.documentElement)
						.getPropertyValue('--primary')
						.trim()
						.toLowerCase(),
					overflow: document.documentElement.scrollWidth > innerWidth,
				};
			});
			expect(typography).toEqual({ fonts: true, primary: '#d91a8c', overflow: false });
			if (width < 768) {
				await page.getByRole('button', { name: 'Open navigation', exact: true }).focus();
				await page.keyboard.press('Enter');
				await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
				await expect(
					page.getByRole('img', { name: 'sysCraft', exact: true }),
				).toBeVisible();
				const closeNavigation = page.getByRole('button', { name: 'Close navigation' });
				await expect(closeNavigation).toBeFocused();
				await expect(closeNavigation).toHaveCSS('outline-style', 'solid');
				await expect(closeNavigation).toHaveCSS('outline-width', '2px');
				await page.keyboard.press('Escape');
				await expect(page.getByRole('dialog')).toHaveCount(0);
				await expect(
					page.getByRole('button', { name: 'Open navigation', exact: true }),
				).toBeFocused();
			} else {
				await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
				await expect(
					page.getByRole('img', { name: 'SysCraft', exact: true }),
				).toBeVisible();
				await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
			}
			await page.getByRole('combobox', { name: 'Theme preference' }).selectOption('system');
			await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
			await expect(page.locator('html')).toHaveClass(theme === 'light' ? /dark/ : /^$/);
		});
	}
}

test('navigates from live Overview to Reverse proxy with a styled table', async ({ page }) => {
	await page.context().addCookies(cookies);
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
	await page.evaluate(() => {
		const main = document.querySelector('main')!;
		const observer = new MutationObserver(() => {
			if (main.textContent?.includes('Resource utilization')) {
				main.dataset.dashboardFlash = 'true';
			}
		});
		observer.observe(main, { childList: true, subtree: true, characterData: true });
	});
	await page
		.getByRole('navigation', { name: 'Main navigation' })
		.getByRole('link', { name: 'Reverse proxy' })
		.click();
	await expect(page.getByRole('heading', { name: 'Reverse proxies' })).toBeVisible();
	const table = page.getByRole('table');
	await expect(table).toHaveCSS('border-collapse', 'collapse');
	await expect(table.getByRole('columnheader').first()).toHaveCSS('padding-inline-start', '16px');
	await expect(table.locator('thead')).toHaveCSS('border-bottom-width', '1px');
	expect(await page.locator('main').getAttribute('data-dashboard-flash')).toBeNull();
});

test('keeps live Security mounted until the Proxy route replaces it', async ({ page }) => {
	await page.context().addCookies(cookies);
	await page.goto('/security');
	const main = page.locator('main');
	await expect(main.getByRole('heading', { name: 'Security', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: /Use (light|dark) theme/ })).toBeEnabled();
	await expect(main.getByText('Security activity', { exact: true })).toHaveCount(0);

	await page.evaluate(() => {
		const main = document.querySelector('main')!;
		const observer = new MutationObserver(() => {
			if (main.textContent?.includes('Security activity')) {
				main.dataset.demoFlash = 'true';
			}
		});
		observer.observe(main, { childList: true, subtree: true, characterData: true });
	});
	let delayedRequests = 0;
	await page.route('**/_serverFn/**', async (route) => {
		delayedRequests++;
		await new Promise((resolve) => setTimeout(resolve, 350));
		await route.continue();
	});
	await page
		.getByRole('navigation', { name: 'Main navigation' })
		.getByRole('link', { name: 'Reverse proxy' })
		.click();
	await expect(main.getByRole('heading', { name: 'Reverse proxies' })).toBeVisible();
	await expect(main.getByRole('table')).toBeVisible();
	expect(delayedRequests).toBeGreaterThan(0);
	expect(await main.getAttribute('data-demo-flash')).toBeNull();
});
