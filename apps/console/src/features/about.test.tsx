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
	it('renders shared AI model share breakdown, language metrics, and stays in sync with creditsData', async () => {
		expect(buildStats.totalCommits).toBe(creditsData.summary.total_commits);
		expect(buildStats.models.length).toBe(creditsData.models.length);

		renderAbout();
		expect(await screen.findByRole('heading', { name: 'About SysCraft' })).toBeTruthy();
		expect(screen.getByRole('img', { name: 'sysCraft' })).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'AI model share breakdown' })).toBeTruthy();
		expect(screen.getByText('GPT-6.1-Sol')).toBeTruthy();
		expect(screen.getByText('GPT-6.2-Sol')).toBeTruthy();
		expect(screen.getByText('Gemini 4 Neon')).toBeTruthy();
		expect(screen.getByText('TypeScript / TSX')).toBeTruthy();
		expect(screen.getByText('Rust')).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'Human contributors' })).toBeNull();
		expect(
			screen.getByRole('link', { name: /View contributor & AI attribution/i }),
		).toBeTruthy();
		expect(screen.getByRole('link', { name: 'About' }).getAttribute('aria-current')).toBe(
			'page',
		);
	});
});
