// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	envs: [
		{
			id: 'env-1',
			websiteId: 'site-1',
			name: 'production',
			label: 'Production',
			domains: ['app.example.com'],
			cpuCores: 2,
			memoryMib: 1024,
			accessMode: 'public',
			allowedCidrs: [],
			autoDeployBranch: 'main',
			pendingRestart: true,
			lastAppliedAt: null,
			variables: [
				{
					id: 'var-1',
					environmentId: 'env-1',
					key: 'API_SECRET',
					isSecret: true,
					value: null,
					hasValue: true,
					fingerprint: 'abcdef1234567890abcdef12',
					createdAt: '2026-12-10T10:00:00.000Z',
					updatedAt: '2026-12-10T10:00:00.000Z',
				},
				{
					id: 'var-2',
					environmentId: 'env-1',
					key: 'LOG_LEVEL',
					isSecret: false,
					value: 'info',
					hasValue: true,
					fingerprint: null,
					createdAt: '2026-12-10T10:00:00.000Z',
					updatedAt: '2026-12-10T10:00:00.000Z',
				},
			],
			createdAt: '2026-12-10T10:00:00.000Z',
			updatedAt: '2026-12-10T10:00:00.000Z',
		},
	],
	upsertEnv: vi.fn(),
	upsertVar: vi.fn(),
	deleteVar: vi.fn(),
	applyEnv: vi.fn(),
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

vi.mock('@/lib/environments.functions', () => ({
	getWebsiteEnvironments: async () => ({ data: mocks.envs, error: null }),
	upsertWebsiteEnvironment: mocks.upsertEnv,
	upsertEnvironmentVariable: mocks.upsertVar,
	deleteEnvironmentVariable: mocks.deleteVar,
	applyWebsiteEnvironment: mocks.applyEnv,
}));

vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({
		data: {
			id: 'site-1',
			name: 'env-app',
			primaryDomain: 'app.example.com',
			type: 'git-docker',
			runtime: {
				type: 'git-docker',
				git: { repositoryUrl: 'https://git.example.org/app.git' },
			},
		},
		error: null,
	}),
}));

import { WebsiteEnvironmentsTab } from './website-environments';

function renderWithQuery(node: ReactNode) {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);
}

describe('Website environments UI', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('displays masked secrets, pending restart notice, and triggers apply runtime', async () => {
		mocks.applyEnv.mockResolvedValue({ data: { environment: {}, operation: {} }, error: null });
		renderWithQuery(<WebsiteEnvironmentsTab id="site-1" />);

		await waitFor(() => {
			expect(screen.getByText('API_SECRET')).toBeTruthy();
			expect(screen.getByText('[Secret · abcdef123456]')).toBeTruthy();
			expect(screen.getByText('LOG_LEVEL')).toBeTruthy();
			expect(screen.getByText(/require applying and restarting/)).toBeTruthy();
		});

		fireEvent.click(screen.getByRole('button', { name: 'Apply & restart runtime' }));
		await waitFor(() => {
			expect(mocks.applyEnv).toHaveBeenCalledWith({
				data: expect.objectContaining({ environmentId: 'env-1' }),
			});
		});
	});
});
