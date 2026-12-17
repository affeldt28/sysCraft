// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	overview: {
		schedules: [
			{
				id: 'pol-1',
				websiteId: 'site-1',
				websiteName: 'wp-shop',
				primaryDomain: 'shop.example.com',
				serverName: 'Primary Host',
				enabled: true,
				scheduleCron: '0 3 * * 0',
				timezone: 'UTC',
				coreMode: 'auto',
				pluginMode: 'notify',
				themeMode: 'manual',
				requireBackup: true,
				backupMaxAgeHours: 24,
				lastRunAt: null,
				nextRunAt: '2026-12-13T03:00:00.000Z',
				createdAt: '2026-12-10T10:00:00.000Z',
				updatedAt: '2026-12-10T10:00:00.000Z',
			},
		],
		pendingSites: [
			{
				websiteId: 'site-1',
				websiteName: 'wp-shop',
				primaryDomain: 'shop.example.com',
				serverName: 'Primary Host',
				coreUpdates: ['6.7.2'],
				plugins: ['woocommerce'],
				themes: [],
			},
		],
		runs: [
			{
				id: 'run-1',
				websiteId: 'site-1',
				websiteName: 'wp-shop',
				primaryDomain: 'shop.example.com',
				policyId: 'pol-1',
				trigger: 'scheduled',
				status: 'Failed',
				scopes: ['core'],
				operationIds: [],
				summary: null,
				errorMessage: 'No verified backup found within 24 hours.',
				startedAt: '2026-12-10T03:00:00.000Z',
				completedAt: '2026-12-10T03:00:02.000Z',
				createdAt: '2026-12-10T03:00:00.000Z',
			},
		],
		failedRuns: [],
	},
	siteDetails: {
		website: { id: 'site-1', name: 'wp-shop', primaryDomain: 'shop.example.com' },
		policy: {
			id: 'pol-1',
			websiteId: 'site-1',
			enabled: true,
			scheduleCron: '0 3 * * 0',
			timezone: 'UTC',
			coreMode: 'auto',
			pluginMode: 'notify',
			themeMode: 'manual',
			requireBackup: true,
			backupMaxAgeHours: 24,
			lastRunAt: null,
			nextRunAt: '2026-12-13T03:00:00.000Z',
			createdAt: '2026-12-10T10:00:00.000Z',
			updatedAt: '2026-12-10T10:00:00.000Z',
		},
		runs: [],
		pendingUpdates: { coreUpdates: ['6.7.2'], plugins: ['woocommerce'], themes: [] },
	},
	upsert: vi.fn(),
	trigger: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
	Link: ({
		to,
		children,
		activeOptions: _activeOptions,
		activeProps: _activeProps,
		...rest
	}: {
		to: string;
		children: ReactNode;
		activeOptions?: unknown;
		activeProps?: unknown;
	}) => (
		<a href={to} {...rest}>
			{children}
		</a>
	),
}));

vi.mock('@/lib/maintenance.functions', () => ({
	getMaintenanceOverview: async () => ({ data: mocks.overview, error: null }),
	getWebsiteMaintenance: async () => ({ data: mocks.siteDetails, error: null }),
	upsertMaintenancePolicy: mocks.upsert,
	triggerMaintenanceRun: mocks.trigger,
}));

import { MaintenanceConsole, WebsiteMaintenanceTab } from './maintenance';

function renderWithQuery(node: ReactNode) {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);
}

describe('WordPress maintenance UI', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('renders pending updates, schedules, and history views', async () => {
		renderWithQuery(<MaintenanceConsole tab="overview" />);
		await waitFor(() => {
			expect(screen.getByText('wp-shop (shop.example.com)')).toBeTruthy();
			expect(screen.getByText('1 core · 1 plugins · 0 themes')).toBeTruthy();
		});
		cleanup();

		renderWithQuery(<MaintenanceConsole tab="history" />);
		await waitFor(() => {
			expect(screen.getByText('No verified backup found within 24 hours.')).toBeTruthy();
		});
	});

	it('saves maintenance policy and triggers manual update checks', async () => {
		mocks.upsert.mockResolvedValue({ data: mocks.siteDetails.policy, error: null });
		mocks.trigger.mockResolvedValue({ data: { run: {}, operation: {} }, error: null });
		renderWithQuery(<WebsiteMaintenanceTab id="site-1" />);

		await waitFor(() => {
			expect(screen.getByText('6.7.2')).toBeTruthy();
			expect(screen.getByText('woocommerce')).toBeTruthy();
		});

		fireEvent.click(screen.getByRole('button', { name: 'Check updates' }));
		await waitFor(() => {
			expect(mocks.trigger).toHaveBeenCalledWith({
				data: expect.objectContaining({ websiteId: 'site-1', checkOnly: true }),
			});
		});

		fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
		await waitFor(() => {
			expect(mocks.upsert).toHaveBeenCalledWith({
				data: expect.objectContaining({
					websiteId: 'site-1',
					coreMode: 'auto',
					requireBackup: true,
				}),
			});
		});
	});
});
