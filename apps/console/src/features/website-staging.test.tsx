// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	detail: {} as Record<string, unknown>,
	list: [] as Array<Record<string, unknown>>,
	promote: vi.fn(),
	refresh: vi.fn(),
	protect: vi.fn(),
	create: vi.fn(),
	mutate: vi.fn(),
	navigate: vi.fn(),
}));

vi.mock('@/lib/staging.functions', () => ({
	getStagingEnvironments: async () => ({ data: mocks.list, error: null }),
	getStagingEnvironmentDetails: async () => ({ data: mocks.detail, error: null }),
	promoteStaging: mocks.promote,
	refreshStaging: mocks.refresh,
	updateStagingAccess: mocks.protect,
	createStaging: mocks.create,
}));

vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({
		data: {
			id: 'prod-1',
			name: 'Production Site',
			primaryDomain: 'shop.example.com',
			type: 'wordpress',
			environmentKind: 'production',
			sourceWebsiteId: null,
			observedState: 'running',
			provisioningStatus: 'Succeeded',
		},
		error: null,
	}),
	mutateWebsite: mocks.mutate,
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));

vi.mock('@/components/shared/ui', async (original) => ({
	...(await original<typeof import('@/components/shared/ui')>()),
	Card: ({ title, children }: { title?: string; children: ReactNode }) => (
		<section>
			<h2>{title}</h2>
			{children}
		</section>
	),
	PageHeader: ({ title, children }: { title: string; children: ReactNode }) => (
		<header>
			<h1>{title}</h1>
			{children}
		</header>
	),
	Tabs: () => null,
	NavLink: ({
		children,
		href,
		...props
	}: {
		children: ReactNode;
		href: string;
	} & Record<string, unknown>) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
	Badge: ({ status }: { status: string }) => <span>{status}</span>,
	DataTable: ({ rows, empty }: { rows: unknown[]; empty: string }) => (
		<div>{rows.length === 0 ? empty : `rows:${rows.length}`}</div>
	),
}));

import { StagingEnvironmentDetailPage, StagingEnvironmentsPanel } from './website-staging';

function renderWithQuery(node: ReactNode) {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);
}

describe('WordPress staging UI', () => {
	afterEach(cleanup);

	beforeEach(() => {
		mocks.promote.mockReset();
		mocks.refresh.mockReset();
		mocks.protect.mockReset();
		mocks.create.mockReset();
		mocks.mutate.mockReset();
		mocks.promote.mockResolvedValue({ data: { id: 'op-promote' }, error: null });
		mocks.refresh.mockResolvedValue({ data: { id: 'op-refresh' }, error: null });
		mocks.list = [
			{
				id: 'stage-1',
				name: 'staging-shop',
				primaryDomain: 'staging.shop.example.com',
				serverName: 'eu-west-1',
				databaseName: 'syscraft_wp_stage1',
				observedState: 'running',
				provisioningStatus: 'Succeeded',
				lastSyncedAt: new Date().toISOString(),
				lastOperation: null,
			},
		];
		mocks.detail = {
			id: 'stage-1',
			name: 'staging-shop',
			primaryDomain: 'staging.shop.example.com',
			serverName: 'eu-west-1',
			observedState: 'running',
			provisioningStatus: 'Succeeded',
			lastSyncedAt: new Date().toISOString(),
			sourceWebsite: {
				id: 'prod-1',
				name: 'Production Site',
				primaryDomain: 'shop.example.com',
			},
			database: {
				id: 'db-1',
				name: 'syscraft_wp_stage1',
				instanceName: 'Hosting MariaDB',
				status: 'ready',
			},
			components: [],
			operations: [],
			hasRecentProductionBackup: false,
			latestProductionBackupAt: null,
			stagingConfig: {
				accessProtection: {
					mode: 'basic_auth',
					basicAuthUsername: 'reviewer',
					allowedCidrs: [],
					blockIndexing: true,
				},
				safetyConfig: {
					wpEnvironmentType: 'staging',
					disableOutboundMail: true,
					disableWpCron: true,
					blockIndexing: true,
					blockExternalHttp: false,
				},
			},
		};
	});

	it('renders listed staging environments on website staging tab', async () => {
		renderWithQuery(<StagingEnvironmentsPanel websiteId="prod-1" />);
		expect(await screen.findByText('rows:1')).toBeTruthy();
		expect(screen.getByText('Create staging environment')).toBeTruthy();
	});

	it('blocks promotion without a verified backup and requires explicit confirmation when backup exists', async () => {
		renderWithQuery(<StagingEnvironmentDetailPage websiteId="prod-1" stagingId="stage-1" />);
		const pushBtn = (await screen.findByRole('button', {
			name: 'Push staging to production',
		})) as HTMLButtonElement;
		expect(pushBtn.disabled).toBe(true);
		expect(
			screen.getByText(/No recent completed production backup found within 72 hours/),
		).toBeTruthy();

		cleanup();
		mocks.detail.hasRecentProductionBackup = true;
		mocks.detail.latestProductionBackupAt = new Date().toISOString();

		renderWithQuery(<StagingEnvironmentDetailPage websiteId="prod-1" stagingId="stage-1" />);
		const btn = (await screen.findByRole('button', {
			name: 'Push staging to production',
		})) as HTMLButtonElement;
		expect(btn.disabled).toBe(true);

		fireEvent.change(screen.getByLabelText('Type shop.example.com to confirm overwrite'), {
			target: { value: 'shop.example.com' },
		});
		fireEvent.click(
			screen.getByLabelText(
				'I confirm production data will be replaced using the selected mode.',
			),
		);
		expect(btn.disabled).toBe(false);

		fireEvent.click(btn);
		await waitFor(() => expect(mocks.promote).toHaveBeenCalledOnce());
		expect(mocks.promote.mock.calls[0]?.[0].data).toMatchObject({
			stagingWebsiteId: 'stage-1',
			mode: 'files_and_database',
			confirmProductionDomain: 'shop.example.com',
			acknowledgeOverwrite: true,
		});
	});
});
