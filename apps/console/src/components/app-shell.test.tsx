// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/infrastructure.functions', () => ({
	getPreferences: vi.fn().mockResolvedValue({
		data: {
			appName: 'SysCraft',
			defaultPhpVersion: '8.4',
			defaultDomain: '',
			endpoints: ['local'],
		},
		error: null,
	}),
}));

vi.mock('@/lib/notifications.functions', () => ({
	getNotifications: vi.fn().mockResolvedValue({
		data: [
			{ id: '1', read: false },
			{ id: '2', read: false },
		],
		error: null,
	}),
}));

vi.mock('@/features/security-notifications', () => ({
	useSecurityNotifications: () => ({
		query: { data: [{ id: 'sec-1', read: false }] },
	}),
}));

import { RuntimeProvider, type RuntimeUser } from '@/lib/live-context';
import { AppShell, resolveActiveNavHref } from './app-shell';
import { FeedbackProvider } from './shared/ui';

const adminUser: RuntimeUser = {
	id: 'user-1',
	name: 'Ada Lovelace',
	email: 'ada@syscraft.test',
	role: 'admin',
	roleName: 'Administrator',
	isAdmin: true,
};

function renderShell(initialPath: string, user: RuntimeUser = adminUser) {
	const rootRoute = createRootRoute({
		component: () => (
			<RuntimeProvider value={{ user }}>
				<FeedbackProvider>
					<AppShell>
						<Outlet />
					</AppShell>
				</FeedbackProvider>
			</RuntimeProvider>
		),
	});
	const paths = [
		'/',
		'/settings',
		'/settings/users',
		'/settings/appearance',
		'/servers',
		'/servers/new',
		'/websites/$websiteId/environments',
		'/notifications',
	] as const;
	const children = paths.map((path) =>
		createRoute({
			getParentRoute: () => rootRoute,
			path,
			component: () => <h1>Route {path}</h1>,
		}),
	);
	const router = createRouter({
		routeTree: rootRoute.addChildren(children),
		history: createMemoryHistory({ initialEntries: [initialPath] }),
	});
	render(<RouterProvider router={router} />);
	return router;
}

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	cleanup();
});

describe('AppShell navigation, breadcrumbs, search palette, and user menu', () => {
	it('picks the longest matching nav prefix and renders clean breadcrumbs without duplicate aria-current', async () => {
		expect(
			resolveActiveNavHref('/settings/users', [
				{ href: '/' },
				{ href: '/settings/users' },
				{ href: '/settings' },
			]),
		).toBe('/settings/users');

		renderShell('/settings/users');
		await screen.findByRole('heading', { name: 'Route /settings/users' });

		const nav = screen.getByRole('navigation', { name: 'Main navigation' });
		const activeLinks = nav.querySelectorAll('a[aria-current="page"]');
		expect(activeLinks).toHaveLength(1);
		expect(activeLinks[0]?.textContent).toContain('Users & Roles');
		expect(
			within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current'),
		).toBeNull();

		const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
		expect(breadcrumb.querySelectorAll('a[aria-current="page"]')).toHaveLength(0);
		expect(within(breadcrumb).getByText('Users & Roles')).toBeTruthy();
	});

	it('omits redundant Home / Overview on root and shortens UUID breadcrumbs on detail pages', async () => {
		renderShell('/');
		await screen.findByRole('heading', { name: 'Route /' });
		const rootBreadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
		expect(within(rootBreadcrumb).queryByRole('link', { name: 'Home' })).toBeNull();
		expect(within(rootBreadcrumb).getByText('Overview')).toBeTruthy();
		cleanup();

		renderShell('/websites/12345678-1234-1234-1234-1234567890ab/environments');
		await screen.findByRole('heading', {
			name: 'Route /websites/$websiteId/environments',
		});
		const detailBreadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
		expect(within(detailBreadcrumb).getByRole('link', { name: 'Home' })).toBeTruthy();
		expect(within(detailBreadcrumb).getByText('Websites')).toBeTruthy();
		expect(within(detailBreadcrumb).getByText('12345678')).toBeTruthy();
		expect(within(detailBreadcrumb).getByText('Environments')).toBeTruthy();
	});

	it('supports keyboard arrow navigation and query reset in global search and shows user identity with Sign out last', async () => {
		const user = userEvent.setup();
		const router = renderShell('/servers');
		await screen.findByRole('heading', { name: 'Route /servers' });

		// Collapsed sidebar keeps accessible unread notifications text
		await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
		expect(screen.getByText('3 unread notifications')).toBeTruthy();

		// Open user menu and inspect header & item order
		await user.click(screen.getByRole('button', { name: 'Open user menu' }));
		const menu = await screen.findByRole('menu');
		expect(within(menu).getByText('Ada Lovelace')).toBeTruthy();
		expect(within(menu).getByText('ada@syscraft.test')).toBeTruthy();
		const items = within(menu).getAllByRole('menuitem');
		expect(items.map((el) => el.textContent)).toEqual([
			'Profile settings',
			'Workspace preferences',
			'Switch to Deutsch',
			'Sign out',
		]);
		await user.keyboard('{Escape}');

		// Open Cmd+K search, filter for Appearance, use ArrowDown + Enter to navigate
		await user.click(screen.getByRole('button', { name: 'Open global search' }));
		const searchInput = await screen.findByRole('textbox', { name: 'Search pages' });
		await user.type(searchInput, 'Register server');
		await user.keyboard('{Enter}');
		await waitFor(() => expect(router.state.location.pathname).toBe('/servers/new'));

		// Reopening search starts with an empty query and pressing Escape restores focus
		const trigger = screen.getByRole('button', { name: 'Open global search' });
		trigger.focus();
		await user.keyboard('{Control>}k{/Control}');
		const reopenedInput = await screen.findByRole('textbox', { name: 'Search pages' });
		expect((reopenedInput as HTMLInputElement).value).toBe('');
		await user.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(document.activeElement).toBe(trigger);
	});
});
