// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStats } from '@/lib/build-stats';
import { creditsData } from '@/lib/credits';
import { AboutPage } from './about';

afterEach(cleanup);

function renderAbout() {
	const root = createRootRoute({ component: Outlet });
	const settings = createRoute({
		getParentRoute: () => root,
		path: '/settings',
		component: () => <div>General settings</div>,
	});
	const about = createRoute({
		getParentRoute: () => root,
		path: '/settings/about',
		component: () => <AboutPage />,
	});
	const credits = createRoute({
		getParentRoute: () => root,
		path: '/settings/credits',
		component: () => <div>Credits page</div>,
	});
	const router = createRouter({
		routeTree: root.addChildren([settings, about, credits]),
		history: createMemoryHistory({ initialEntries: ['/settings/about'] }),
	});
	render(<RouterProvider router={router} />);
}

describe('AboutPage', () => {
	it('renders product overview and source repository without moved metrics or AI breakdowns', async () => {
		expect(buildStats.totalCommits).toBe(creditsData.summary.total_commits);

		renderAbout();
		expect(await screen.findByRole('heading', { name: 'About SysCraft' })).toBeTruthy();
		expect(screen.getByRole('img', { name: 'sysCraft' })).toBeTruthy();
		for (const name of ['Agent', 'Console', 'Core', 'Database']) {
			expect(screen.getByText(name).nextElementSibling?.textContent).toBeTruthy();
		}
		expect(screen.getByRole('link', { name: /Source repository/i })).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'Lines of code by language' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'AI model share breakdown' })).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Human contributors' })).toBeNull();
		expect(screen.queryByText('Lines of code')).toBeNull();
		expect(screen.queryByText('Source code')).toBeNull();
		expect(screen.queryByText('Tracked files')).toBeNull();
		expect(screen.queryByText('Recorded AI tokens')).toBeNull();
		expect(screen.getByRole('link', { name: 'About' }).getAttribute('aria-current')).toBe(
			'page',
		);
	});
});
