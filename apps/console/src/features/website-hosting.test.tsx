// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ command: vi.fn(), site: {} as Record<string, unknown> }));
vi.mock('@/lib/websites.functions', () => ({
	getWebsite: async () => ({ data: mocks.site, error: null }),
	mutateWebsite: mocks.command,
	getWebsites: async () => ({ data: [], error: null }),
	addWebsite: vi.fn(),
}));
vi.mock('@/lib/infrastructure.functions', () => ({
	getInfrastructure: async () => ({ data: { servers: [] }, error: null }),
}));
vi.mock('./docker-management', () => ({ OperationPanel: () => <p>Persisted operations</p> }));
vi.mock('./docker-logs', () => ({ DockerLogs: () => <p>Live logs</p> }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/components/shared/ui', () => ({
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
	NavLink: ({ children }: { children: ReactNode }) => <span>{children}</span>,
	Badge: ({ status }: { status: string }) => <span>{status}</span>,
	DataTable: () => null,
}));

import { HostedWebsite } from './website-hosting';

it('shows GitHub deployment controls and queues a redeploy without WordPress actions', async () => {
	mocks.site.runtime = {
		...(mocks.site.runtime as object),
		type: 'github-static',
		github: {
			repository: 'owner/private-site',
			branch: 'main',
			root: '.',
			build_command: 'npm ci && npm run build',
			output: 'dist',
			auto_deploy: true,
		},
	};
	wrap('overview');
	fireEvent.click(await screen.findByRole('button', { name: 'Deploy latest commit' }));
	await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce());
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'redeploy',
		purgeData: false,
		purgeDatabase: false,
	});
	expect(screen.queryByText('WordPress administrator')).toBeNull();
});

const wrap = (tab: string) =>
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<HostedWebsite id="site" tab={tab} />
		</QueryClientProvider>,
	);
afterEach(cleanup);
beforeEach(() => {
	mocks.command.mockReset();
	mocks.command.mockResolvedValue({ data: { id: 'operation' }, error: null });
	mocks.site = {
		id: 'site',
		name: 'My website',
		primaryDomain: 'test.localhost',
		serverId: 'server',
		provisioningStatus: 'Succeeded',
		observedState: 'running',
		runtime: {
			type: 'wordpress',
			version_policy: 'stable',
			php: {
				version: '8.4',
				memory_mib: 128,
				upload_mib: 64,
				execution_seconds: 60,
				opcache: true,
			},
			cpu_cores: 1,
			memory_mib: 512,
			restart_policy: 'unless-stopped',
		},
		domains: [],
		observation: null,
		lastDeploymentAt: null,
	};
});
it('requires website-name confirmation and retains all data by default', async () => {
	wrap('settings');
	const remove = await screen.findByRole('button', { name: 'Remove website' });
	expect((remove as HTMLButtonElement).disabled).toBe(true);
	fireEvent.change(screen.getByLabelText('Type My website to remove this website'), {
		target: { value: 'My website' },
	});
	fireEvent.click(remove);
	await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce());
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'delete',
		purgeData: false,
		purgeDatabase: false,
	});
});
it('requires an explicit recovery acknowledgement before purging data', async () => {
	wrap('settings');
	await screen.findByRole('heading', { name: 'Remove website' });
	fireEvent.change(screen.getByLabelText('Type My website to remove this website'), {
		target: { value: 'My website' },
	});
	fireEvent.click(screen.getByLabelText('Permanently delete website files'));
	const remove = screen.getByRole('button', { name: 'Remove website' });
	expect((remove as HTMLButtonElement).disabled).toBe(true);
	fireEvent.click(screen.getByLabelText('I understand this cannot be recovered automatically.'));
	fireEvent.click(remove);
	await waitFor(() => expect(mocks.command).toHaveBeenCalledOnce());
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'delete',
		purgeData: true,
		acknowledgeNoBackup: true,
	});
});
it('does not report an action as completed when it has only been queued', async () => {
	mocks.site.provisioningStatus = 'Running';
	wrap('overview');
	const stop = await screen.findByRole('button', { name: 'Stop' });
	expect((stop as HTMLButtonElement).disabled).toBe(true);
	expect(screen.getByText('Persisted operations')).toBeTruthy();
	expect(mocks.command).not.toHaveBeenCalled();
});
