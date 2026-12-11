// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	allDeployments: {
		deployments: [
			{
				id: 'dep-1',
				websiteId: 'site-1',
				operationId: 'op-1',
				repositoryUrl: 'https://git.example.org/org/app.git',
				branch: 'main',
				tag: null,
				commitSha: '1111111abcdef1111111abcdef1111111abcdef1',
				imageTag: 'syscraft-git-site1:dep1',
				imageDigest: 'sha256:aaaa1111bbbb',
				buildStrategy: 'dockerfile',
				buildStatus: 'Succeeded',
				deploymentStatus: 'Succeeded',
				actor: 'admin',
				logExcerpt: 'Build succeeded with [REDACTED] secret',
				rollbackOfDeploymentId: null,
				isActive: false,
				startedAt: '2026-12-10T10:00:00.000Z',
				completedAt: '2026-12-10T10:01:00.000Z',
				createdAt: '2026-12-10T10:00:00.000Z',
			},
			{
				id: 'dep-2',
				websiteId: 'site-1',
				operationId: 'op-2',
				repositoryUrl: 'https://git.example.org/org/app.git',
				branch: 'main',
				tag: null,
				commitSha: '2222222abcdef2222222abcdef2222222abcdef2',
				imageTag: 'syscraft-git-site1:dep2',
				imageDigest: 'sha256:cccc2222dddd',
				buildStrategy: 'dockerfile',
				buildStatus: 'Succeeded',
				deploymentStatus: 'Succeeded',
				actor: 'admin',
				logExcerpt: 'Active revision running on port 3000',
				rollbackOfDeploymentId: null,
				isActive: true,
				startedAt: '2026-12-10T11:00:00.000Z',
				completedAt: '2026-12-10T11:01:00.000Z',
				createdAt: '2026-12-10T11:00:00.000Z',
			},
		],
		websites: [
			{
				id: 'site-1',
				name: 'docs-app',
				title: 'Docs App',
				primaryDomain: 'docs.example.com',
				type: 'git-docker',
				serverName: 'Primary Host',
				provisioningStatus: 'Succeeded',
			},
		],
	},
	credentials: [
		{
			id: 'cred-1',
			name: 'Deploy Token',
			authType: 'https_token' as const,
			username: 'bot',
			fingerprint: 'abcdef1234567890abcdef12',
			hasKnownHosts: false,
			createdAt: '2026-12-10T09:00:00.000Z',
			updatedAt: '2026-12-10T09:00:00.000Z',
		},
	],
	createCredential: vi.fn(),
	deleteCredential: vi.fn(),
	createWebsite: vi.fn(),
	trigger: vi.fn(),
	rollback: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children, ...rest }: { to: string; children: ReactNode }) => (
		<a href={to} {...rest}>
			{children}
		</a>
	),
	useNavigate: () => vi.fn(),
}));

vi.mock('@/lib/git-deployments.functions', () => ({
	getAllDeployments: async () => ({ data: mocks.allDeployments, error: null }),
	getGitCredentials: async () => ({ data: mocks.credentials, error: null }),
	getWebsiteDeployments: async () => ({
		data: mocks.allDeployments.deployments,
		error: null,
	}),
	createGitCredential: mocks.createCredential,
	deleteGitCredential: mocks.deleteCredential,
	createGitWebsite: mocks.createWebsite,
	triggerGitDeployment: mocks.trigger,
	rollbackGitDeployment: mocks.rollback,
}));

vi.mock('@/lib/infrastructure.functions', () => ({
	getInfrastructure: async () => ({
		data: {
			servers: [
				{ server: { id: 'srv-1', name: 'Primary Host', hostname: 'host.example.com' } },
			],
		},
		error: null,
	}),
	getPreferences: async () => ({
		data: { appName: 'SysCraft', defaultDomain: '', endpoints: [] },
		error: null,
	}),
}));

vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({
		data: {
			id: 'site-1',
			name: 'docs-app',
			primaryDomain: 'docs.example.com',
			type: 'git-docker',
			runtime: {
				type: 'git-docker',
				git: {
					repositoryUrl: 'https://git.example.org/org/app.git',
					branch: 'main',
					buildStrategy: 'dockerfile',
					rootDirectory: '.',
					buildImage: 'node:24-bookworm-slim',
					buildCommand: 'npm ci && npm run build',
					outputDirectory: 'dist',
					dockerfilePath: 'Dockerfile',
					port: 3000,
				},
			},
			observedState: 'running',
			provisioningStatus: 'Succeeded',
		},
		error: null,
	}),
}));

import { GitDeploymentsConsole, WebsiteDeploymentsTab } from './git-deployments';

function renderWithQuery(node: ReactNode) {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);
}

describe('Git deployments UI', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
	});

	it('renders credentials (without plaintext secrets) and recent deployments', async () => {
		renderWithQuery(<GitDeploymentsConsole />);

		await waitFor(() => {
			expect(screen.getByText('Deploy Token')).toBeTruthy();
			expect(screen.getAllByText('docs-app (docs.example.com)')).toHaveLength(2);
			expect(screen.getByText('Active')).toBeTruthy();
		});
	});

	it('opens build logs and guards rollback with database-unchanged confirmation', async () => {
		mocks.rollback.mockResolvedValue({ data: { deployment: {}, operation: {} }, error: null });
		renderWithQuery(<WebsiteDeploymentsTab id="site-1" />);

		await waitFor(() => {
			expect(screen.getAllByRole('button', { name: 'Build logs' })).toHaveLength(2);
		});

		fireEvent.click(screen.getAllByRole('button', { name: 'Build logs' })[0]!);
		await waitFor(() => {
			expect(screen.getByText(/Build succeeded with \[REDACTED\] secret/)).toBeTruthy();
		});
		fireEvent.click(screen.getByRole('button', { name: 'Close' }));

		fireEvent.click(screen.getByRole('button', { name: 'Roll back' }));
		const confirmBtn = screen.getByRole('button', {
			name: 'Confirm rollback',
		}) as HTMLButtonElement;
		expect(confirmBtn.disabled).toBe(true);

		fireEvent.click(screen.getByRole('checkbox'));
		expect(confirmBtn.disabled).toBe(false);
		fireEvent.click(confirmBtn);

		await waitFor(() => {
			expect(mocks.rollback).toHaveBeenCalledWith({
				data: expect.objectContaining({
					websiteId: 'site-1',
					deploymentId: 'dep-1',
					acknowledgeDatabaseUnchanged: true,
				}),
			});
		});
	});
});
