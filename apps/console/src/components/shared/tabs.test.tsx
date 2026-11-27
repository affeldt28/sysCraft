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
import { afterEach, expect, it } from 'vitest';
import { Tabs } from './ui';

afterEach(cleanup);

function setup(base: string, child: string) {
	const items = [
		{ label: 'Overview', href: base },
		{ label: 'Details', href: `${base}/${child}` },
	];
	const root = createRootRoute({ component: Outlet });
	const overview = createRoute({
		getParentRoute: () => root,
		path: base,
		component: () => <Tabs items={items} active={base} />,
	});
	const details = createRoute({
		getParentRoute: () => root,
		path: `${base}/${child}`,
		component: () => <Tabs items={items} active={`${base}/${child}`} />,
	});
	const router = createRouter({
		routeTree: root.addChildren([overview, details]),
		history: createMemoryHistory({ initialEntries: [base] }),
	});
	render(<RouterProvider router={router} />);
	return router;
}

it.each([
	['/security', 'decisions'],
	['/containers', 'images'],
	['/servers/example', 'metrics'],
	['/databases', 'instances'],
	['/backups', 'storage'],
])('keeps exactly one active tab while navigating %s', async (base, child) => {
	const router = setup(base, child),
		user = userEvent.setup();
	const nav = await screen.findByRole('navigation', { name: 'Page sections' });
	const overview = within(nav).getByRole('link', { name: 'Overview' });
	expect(overview.classList.contains('active')).toBe(true);
	await user.click(within(nav).getByRole('link', { name: 'Details' }));
	await waitFor(() => expect(router.state.location.pathname).toBe(`${base}/${child}`));
	await waitFor(() => {
		const links = within(
			screen.getByRole('navigation', { name: 'Page sections' }),
		).getAllByRole('link');
		expect(links.filter((link) => link.classList.contains('active'))).toHaveLength(1);
		expect(links.filter((link) => link.getAttribute('aria-current') === 'page')).toHaveLength(
			1,
		);
		expect(links[0]?.classList.contains('active')).toBe(false);
		expect(links[1]?.classList.contains('active')).toBe(true);
	});
	await user.click(screen.getByRole('link', { name: 'Overview' }));
	await waitFor(() =>
		expect(screen.getByRole('link', { name: 'Overview' }).classList.contains('active')).toBe(
			true,
		),
	);
});
