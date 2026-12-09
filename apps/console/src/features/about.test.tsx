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
	const router = createRouter({
		routeTree: root.addChildren([settings, about]),
		history: createMemoryHistory({ initialEntries: ['/settings/about'] }),
	});
	render(<RouterProvider router={router} />);
}

describe('AboutPage', () => {
	it('renders contributors, AI models, line diffs, and language breakdown', async () => {
		renderAbout();
		expect(await screen.findByRole('heading', { name: 'About SysCraft' })).toBeTruthy();
		expect(screen.getByRole('img', { name: 'sysCraft' })).toBeTruthy();
		expect(screen.getByRole('link', { name: /affeldt28/ })).toBeTruthy();
		expect(screen.getByText('GPT-6.1-Sol')).toBeTruthy();
		expect(screen.getByText('GPT-6.2-Sol')).toBeTruthy();
		expect(screen.getByText('Codex Auto Review')).toBeTruthy();
		expect(screen.getByText('Qwen 3.8 27B')).toBeTruthy();
		expect(screen.getByText('+97,340')).toBeTruthy();
		expect(screen.getByText('-36,469')).toBeTruthy();
		expect(screen.getByText('TypeScript / TSX')).toBeTruthy();
		expect(screen.getByText('Rust')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'About' }).getAttribute('aria-current')).toBe(
			'page',
		);
	});
});
