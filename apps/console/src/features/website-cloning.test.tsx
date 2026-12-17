// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	startClone: vi.fn(),
	targets: {} as Record<string, unknown>,
	navigate: vi.fn(),
}));

vi.mock('@/lib/cloning.functions', () => ({
	getCloneTargets: async () => ({ data: mocks.targets, error: null }),
	startWebsiteClone: mocks.startClone,
}));

vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({
		data: {
			id: 'src-site',
			name: 'Source Site',
			title: 'Source Site',
			primaryDomain: 'blog.example.com',
			serverId: 'srv-a',
			type: 'wordpress',
			environmentKind: 'production',
			observedState: 'running',
			provisioningStatus: 'Succeeded',
		},
		error: null,
	}),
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
}));

import { WebsiteClonePage } from './website-cloning';

describe('Website cloning UI', () => {
	afterEach(cleanup);

	beforeEach(() => {
		mocks.startClone.mockReset();
		mocks.navigate.mockReset();
		mocks.startClone.mockResolvedValue({
			data: { website: { id: 'cloned-1' }, operationId: 'op-1', mode: 'cross_server' },
			error: null,
		});
		mocks.targets = {
			servers: [
				{
					id: 'srv-a',
					name: 'Node A',
					hostname: 'a.example.test',
					hasHostingDatabase: true,
				},
				{
					id: 'srv-b',
					name: 'Node B',
					hostname: 'b.example.test',
					hasHostingDatabase: true,
				},
			],
			repositories: [
				{
					id: 'repo-s3',
					name: 'S3 Backups',
					health: 'ready',
					bucket: 'syscraft-clones',
					region: 'eu-central-1',
				},
			],
		};
	});

	it('switches between same-server and cross-server clone flows and submits selected repository', async () => {
		render(
			<QueryClientProvider
				client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
			>
				<WebsiteClonePage websiteId="src-site" />
			</QueryClientProvider>,
		);

		expect(await screen.findByText(/Same-server clone:/)).toBeTruthy();
		const user = userEvent.setup();
		await user.click(screen.getByRole('combobox', { name: /^Target server$/ }));
		await user.click(screen.getByRole('option', { name: /Node B/ }));
		expect(await screen.findByText(/Cross-server clone:/)).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Clone website' }));
		await waitFor(() => expect(mocks.startClone).toHaveBeenCalledOnce());
		expect(mocks.startClone.mock.calls[0]?.[0].data).toMatchObject({
			sourceWebsiteId: 'src-site',
			targetServerId: 'srv-b',
			repositoryId: 'repo-s3',
			hostname: 'clone.blog.example.com',
		});
	});
});
