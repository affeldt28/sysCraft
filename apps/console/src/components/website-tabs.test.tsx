// @vitest-environment happy-dom

import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HostingTools } from './hosting-tools';
import { WebsiteTabs } from './website-tabs';

function renderWithRouter(node: ReactNode) {
	const route = createRootRoute({ component: () => <>{node}</> });
	const router = createRouter({
		routeTree: route,
		history: createMemoryHistory({ initialEntries: ['/websites/site-1'] }),
	});
	return render(<RouterProvider router={router} />);
}

afterEach(cleanup);

describe('WebsiteTabs and HostingTools', () => {
	it('renders WordPress tabs and tool tiles for wordpress websites', async () => {
		renderWithRouter(
			<div>
				<WebsiteTabs id="site-1" siteType="wordpress" active="wordpress" />
				<HostingTools id="site-1" siteType="wordpress" />
			</div>,
		);
		const wpTab = await screen.findByRole('link', { name: 'WordPress' });
		expect(wpTab.getAttribute('aria-current')).toBe('page');
		expect(screen.queryByRole('link', { name: 'Deployments' })).toBeNull();
		expect(screen.getByText('PHP and runtime settings')).toBeTruthy();
	});

	it('hides WordPress and shows Deployments for git websites', async () => {
		renderWithRouter(
			<div>
				<WebsiteTabs id="site-2" siteType="git-docker" active="deployments" />
				<HostingTools id="site-2" siteType="git-docker" />
			</div>,
		);
		const deployTab = await screen.findByRole('link', { name: 'Deployments' });
		expect(deployTab.getAttribute('aria-current')).toBe('page');
		expect(screen.queryByRole('link', { name: 'WordPress' })).toBeNull();
		expect(screen.queryByRole('link', { name: 'Security' })).toBeNull();
		expect(screen.getByText('Runtime and build settings')).toBeTruthy();
	});

	it('hides WordPress and Deployments for default-nginx websites', async () => {
		renderWithRouter(
			<div>
				<WebsiteTabs id="site-3" siteType="default-nginx" active="overview" />
				<HostingTools id="site-3" siteType="default-nginx" />
			</div>,
		);
		const overviewTab = await screen.findByRole('link', { name: 'Overview' });
		expect(overviewTab.getAttribute('aria-current')).toBe('page');
		expect(screen.queryByRole('link', { name: 'WordPress' })).toBeNull();
		expect(screen.queryByRole('link', { name: 'Deployments' })).toBeNull();
		expect(screen.getByRole('link', { name: 'Security' })).toBeTruthy();
	});
});
