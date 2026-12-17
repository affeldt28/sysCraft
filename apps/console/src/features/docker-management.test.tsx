// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	owned: [] as Record<string, unknown>[],
	submit: vi.fn(),
	history: [] as Record<string, unknown>[],
}));
vi.mock('@/lib/infrastructure.functions', () => ({
	getDockerOwnership: async () => ({ data: mocks.owned, error: null }),
	getDockerOperations: async () => ({ data: mocks.history, error: null }),
	submitDockerOperation: mocks.submit,
	reconcileDockerOperation: vi.fn(),
	cancelDockerOperation: vi.fn(),
	getDockerInventory: async () => ({ data: { items: [] }, error: null }),
	getInfrastructure: async () => ({ data: { servers: [] }, error: null }),
}));
vi.mock('@/components/shared/ui', async (original) => ({
	...(await original<typeof import('@/components/shared/ui')>()),
	Card: ({ title, children }: { title?: string; children: React.ReactNode }) => (
		<section>
			<h2>{title}</h2>
			{children}
		</section>
	),
	NavLink: ({
		href,
		children,
		...props
	}: {
		href: string;
		children: React.ReactNode;
	} & Record<string, unknown>) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
	DataTable: () => null,
}));

import { DeployContainer, LifecycleControls, OperationPanel } from './docker-management';

const wrap = (children: React.ReactNode) =>
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{children}
		</QueryClientProvider>,
	);
afterEach(cleanup);
beforeEach(() => {
	mocks.owned = [];
	mocks.history = [];
	mocks.submit.mockReset();
});
it('keeps external resources read only', async () => {
	wrap(
		<LifecycleControls
			labels={{
				'io.syscraft.managed': 'true',
				'io.syscraft.resource-id': String(mocks.owned[0]?.id ?? 'external'),
				'io.syscraft.project-id': 'project',
			}}
			serverId="s"
			dockerId="d"
			running
		/>,
	);
	await screen.findByText('External container · read only');
	expect(screen.queryByRole('button', { name: 'stop' })).toBeNull();
	expect(mocks.submit).not.toHaveBeenCalled();
});
it('requires confirmation and preserves volumes when deleting a managed stopped container', async () => {
	mocks.owned = [{ id: 'resource', kind: 'container', projectId: 'project', dockerId: 'docker' }];
	mocks.submit.mockResolvedValue({ data: { id: 'op' }, error: null });
	wrap(
		<LifecycleControls
			labels={{
				'io.syscraft.managed': 'true',
				'io.syscraft.resource-id': String(mocks.owned[0]?.id ?? 'external'),
				'io.syscraft.project-id': 'project',
			}}
			serverId="server"
			dockerId="docker"
			running={false}
		/>,
	);
	await screen.findByText('SysCraft-managed container');
	fireEvent.click(screen.getByRole('button', { name: 'delete' }));
	expect(mocks.submit).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
	await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
	expect(mocks.submit.mock.calls[0]?.[0].data).toMatchObject({
		serverId: 'server',
		resourceId: 'resource',
		request: { action: 'container_delete' },
	});
	await screen.findByRole('status');
});
it('disables deletion while running and exposes safe operation errors', async () => {
	mocks.owned = [{ id: 'r', kind: 'container', projectId: 'project', dockerId: 'd' }];
	mocks.submit.mockResolvedValue({
		data: null,
		error: { code: 'agent_unavailable', requestId: 'test' },
	});
	wrap(
		<LifecycleControls
			labels={{
				'io.syscraft.managed': 'true',
				'io.syscraft.resource-id': String(mocks.owned[0]?.id ?? 'external'),
				'io.syscraft.project-id': 'project',
			}}
			serverId="s"
			dockerId="d"
			running
		/>,
	);
	await screen.findByText('SysCraft-managed container');
	expect(screen.getByRole('button', { name: 'delete' }).hasAttribute('disabled')).toBe(true);
	fireEvent.click(screen.getByRole('button', { name: 'stop' }));
	fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
	await screen.findByRole('alert');
});
it('shows persisted progress and manual intervention for partial resources', async () => {
	mocks.history = [
		{
			id: 'op',
			type: 'container_create',
			status: 'Interrupted',
			progress: 70,
			requestedBy: 'admin',
			serverId: 's',
			resourceId: 'r',
			resourceType: 'container',
			createdAt: new Date().toISOString(),
			manualIntervention: true,
			safeMessage: 'Connection lost',
		},
	];
	wrap(<OperationPanel />);
	await screen.findByText(/Interrupted · 70%/);
	expect(screen.getByText(/partially created resource has been preserved/)).toBeTruthy();
});
it('starts the deployment wizard with a target server and explicit review steps', () => {
	wrap(<DeployContainer />);
	expect(screen.getByRole('heading', { name: 'Deploy container' })).toBeTruthy();
	expect(screen.getByLabelText('Container name')).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(true);
	expect(screen.getByText('5. Review')).toBeTruthy();
});
