// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getInfrastructure: vi.fn(async () => ({
		data: {
			servers: [
				{
					server: {
						id: 'srv-1',
						name: 'Primary Host',
						hostname: 'primary.local',
						isLocal: true,
						transportMode: 'unix',
						status: 'Connected',
						agentVersion: '0.1.0',
						lastConnectedAt: '2026-12-17T10:00:00.000Z',
					},
					docker: { state: 'available', containers: [] },
					metrics: null,
					info: null,
					infoUpdatedAt: null,
					error: null,
				},
			],
			events: [],
		},
		error: null,
	})),
}));

vi.mock('@tanstack/react-router', () => ({
	Link: ({
		children,
		to,
		activeOptions: _activeOptions,
		activeProps: _activeProps,
		...props
	}: {
		children: ReactNode;
		to: string;
		activeOptions?: unknown;
		activeProps?: unknown;
	}) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
	useNavigate: () => vi.fn(),
}));

vi.mock('@/lib/live-context', () => ({
	useRuntime: () => ({
		user: {
			id: 'admin-1',
			name: 'Admin User',
			email: 'admin@example.test',
			isAdmin: true,
			roleName: 'Administrator',
			permissions: ['settings.manage', 'users.manage'],
		},
	}),
}));

vi.mock('@/lib/infrastructure.functions', () => ({
	getPreferences: async () => ({
		data: {
			appName: 'SysCraft',
			defaultDomain: 'example.test',
			defaultPhpVersion: '8.4',
			phpVersions: ['8.4'],
			endpoints: ['local'],
		},
		error: null,
	}),
	updatePreferences: vi.fn(),
	getInfrastructure: mocks.getInfrastructure,
	getLiveServer: vi.fn(),
	registerServer: vi.fn(),
}));

vi.mock('@/lib/fleet.functions', () => ({
	getFleetOverview: async () => ({
		data: {
			measuredAt: '2026-12-17T10:00:00.000Z',
			totals: {
				servers: 1,
				online: 1,
				offline: 0,
				degraded: 0,
				stale: 0,
				unknown: 0,
				cpuCores: 4,
				cpuReportedServers: 1,
				memoryTotalBytes: 8 * 1024 ** 3,
				memoryAvailableBytes: 4 * 1024 ** 3,
				memoryReportedServers: 1,
				diskTotalBytes: 100 * 1024 ** 3,
				diskAvailableBytes: 80 * 1024 ** 3,
				diskReportedServers: 1,
				runningContainers: 2,
				containersReportedServers: 1,
				websites: 1,
				databaseInstances: 1,
				healthyBackupServers: 1,
				degradedBackupServers: 0,
				managedSecurityServers: 1,
				agentVersions: { '0.1.0': 1 },
			},
			groups: [],
			servers: [
				{
					id: 'srv-1',
					name: 'Primary Host',
					hostname: 'primary.local',
					transportMode: 'unix',
					connectionState: 'Online',
					agentVersion: '0.1.0',
					labels: {},
					telemetry: { cpuCores: 4, memoryAvailableBytes: 4 * 1024 ** 3 },
					backupHealth: 'Healthy',
					securityHealth: 'Managed',
				},
			],
		},
		error: null,
	}),
	getFleetOperations: async () => ({ data: [], error: null }),
	createServerGroup: vi.fn(),
	renameServerGroup: vi.fn(),
	deleteServerGroup: vi.fn(),
	runFleetOperation: vi.fn(),
	cancelFleetOperationAction: vi.fn(),
	evaluateWorkloadPlacement: vi.fn(),
	assignServerGroupMember: vi.fn(),
	removeServerGroupMember: vi.fn(),
	updateServerLabels: vi.fn(),
	getAgentEnrollmentTokens: async () => ({ data: [], error: null }),
	createAgentEnrollmentToken: vi.fn(),
	revokeAgentEnrollmentToken: vi.fn(),
	getServerCredentialStatus: vi.fn(),
	rotateServerCredential: vi.fn(),
	revokeServerCredential: vi.fn(),
}));

vi.mock('./github', () => ({
	GithubSettings: () => (
		<section>
			<h2>GitHub integration</h2>
		</section>
	),
}));

vi.mock('./host-packages', () => ({
	HostPackages: () => null,
}));

vi.mock('@/components/theme-toggle', () => ({
	ThemeSelect: () => <select aria-label="Theme preference" />,
}));

import { LiveDashboard, LiveServers, LiveSettings } from './live';

function renderWithQuery(node: ReactNode) {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);
}

afterEach(() => {
	vi.useRealTimers();
	cleanup();
});

describe('LiveSettings and LiveServers', () => {
	it('renders focused content for each settings section with exact active tab', async () => {
		const { rerender } = renderWithQuery(<LiveSettings section="appearance" />);
		expect(await screen.findByRole('heading', { name: 'Appearance', level: 1 })).toBeTruthy();
		expect(screen.getByRole('combobox', { name: 'Theme preference' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Appearance' }).getAttribute('aria-current')).toBe(
			'page',
		);
		expect(screen.queryByRole('heading', { name: 'Account' })).toBeNull();
		expect(screen.queryByRole('textbox', { name: 'Application name' })).toBeNull();

		rerender(
			<QueryClientProvider
				client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
			>
				<LiveSettings section="api" />
			</QueryClientProvider>,
		);
		expect(
			await screen.findByRole('heading', { name: 'Integrations & API', level: 1 }),
		).toBeTruthy();
		expect(screen.getByRole('heading', { name: 'GitHub integration' })).toBeTruthy();
		expect(
			screen.getByRole('link', { name: 'Integrations' }).getAttribute('aria-current'),
		).toBe('page');
		expect(screen.queryByRole('combobox', { name: 'Theme preference' })).toBeNull();
	});

	it('unifies server table links on /servers while wiring selection checkboxes into Fleet operations', async () => {
		renderWithQuery(<LiveServers />);
		const hostLinks = await screen.findAllByRole('link', { name: 'Primary Host' });
		expect(hostLinks).toHaveLength(1);
		expect(screen.getByText('Connected')).toBeTruthy();
		expect(screen.queryByRole('heading', { name: 'Fleet inventory & telemetry' })).toBeNull();

		fireEvent.click(screen.getByRole('checkbox', { name: 'Select Primary Host' }));
		expect(screen.getByRole('button', { name: 'Run on 1 selected server' })).toBeTruthy();
	});

	it('triggers manual Overview refresh and updates live staleness indicator over time', async () => {
		mocks.getInfrastructure.mockClear();
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
		vi.setSystemTime(new Date('2026-12-17T12:00:00.000Z'));

		renderWithQuery(<LiveDashboard />);
		await waitFor(() => expect(screen.getByText(/Live infrastructure/)).toBeTruthy());
		expect(screen.getByRole('link', { name: 'Add website' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Deploy container' })).toBeTruthy();

		const callsBeforeRefresh = mocks.getInfrastructure.mock.calls.length;
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		await waitFor(() =>
			expect(mocks.getInfrastructure.mock.calls.length).toBeGreaterThan(callsBeforeRefresh),
		);

		act(() => {
			vi.advanceTimersByTime(75_000);
		});
		expect(screen.getByText(/Stale data/)).toBeTruthy();
	});
});
