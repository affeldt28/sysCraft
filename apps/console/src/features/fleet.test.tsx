// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/lib/fleet.functions', () => ({
	getFleetOverview: vi.fn(async () => ({
		data: {
			measuredAt: '2026-12-09T12:00:00.000Z',
			totals: {
				servers: 2,
				online: 1,
				offline: 1,
				degraded: 0,
				stale: 0,
				unknown: 0,
				cpuCores: 4,
				cpuReportedServers: 1,
				memoryTotalBytes: null,
				memoryAvailableBytes: null,
				memoryReportedServers: 0,
				diskTotalBytes: null,
				diskAvailableBytes: null,
				diskReportedServers: 0,
				runningContainers: null,
				containersReportedServers: 0,
				websites: 2,
				databaseInstances: 1,
				healthyBackupServers: 1,
				degradedBackupServers: 0,
				managedSecurityServers: 1,
				agentVersions: { '0.1.0': 2 },
			},
			groups: [],
			servers: [],
		},
		error: null,
	})),
}));

import { FleetSummaryMetrics } from './fleet';

it('renders real fleet counts and displays Unavailable instead of zero for missing telemetry', async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={client}>
			<FleetSummaryMetrics />
		</QueryClientProvider>,
	);
	expect(await screen.findByText('1 online / 2 total')).toBeTruthy();
	expect(screen.getByText('4 cores')).toBeTruthy();
	expect(screen.getByText('Measured on 1 of 2 servers')).toBeTruthy();
	expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(3);
	expect(screen.getByText('2 sites · 1 DB instances')).toBeTruthy();
});
