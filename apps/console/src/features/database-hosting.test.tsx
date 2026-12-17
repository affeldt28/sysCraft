// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ command: vi.fn(), logical: vi.fn(), reveal: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => vi.fn(),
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
}));
vi.mock('./docker-management', () => ({ OperationPanel: () => <p>Persisted operations</p> }));
vi.mock('@/lib/databases.functions', () => ({
	getDatabaseInstances: async () => ({
		data: [
			{
				id: '11111111-1111-4111-8111-111111111111',
				serverId: '22222222-2222-4222-8222-222222222222',
				name: 'Shared PostgreSQL',
				engine: 'postgres',
				version: '18',
				serverName: 'Test server',
				purpose: 'hosting',
				observedState: 'ready',
				cpuCores: 1,
				memoryMib: 512,
				maxConnections: 50,
				databases: [
					{
						id: 'db-1',
						name: 'app_production',
						observedState: 'ready',
						ownerUserId: null,
					},
				],
				users: [],
				associations: [],
				grants: [],
				observation: null,
				operation: null,
			},
		],
		error: null,
	}),
	getDatabaseCatalog: async () => ({
		data: { databases: [], users: [], drift: [], external_read_only: [] },
		error: null,
	}),
	addDatabaseInstance: vi.fn(),
	mutateDatabaseInstance: mocks.command,
	mutateDatabase: mocks.logical,
	revealDatabasePassword: mocks.reveal,
}));
vi.mock('@/lib/infrastructure.functions', () => ({
	getInfrastructure: async () => ({
		data: {
			servers: [
				{
					server: {
						id: 'remote',
						name: 'Remote server',
						hostname: 'remote.example.test',
					},
				},
				{ server: { id: 'local', name: 'Docker host', hostname: 'docker', isLocal: true } },
			],
		},
		error: null,
	}),
	getDockerOwnership: async () => ({ data: [], error: null }),
}));

import { CustomDatabasePermissions, DatabaseHosting } from './database-hosting';

function wrap(create?: 'instance') {
	return render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			<DatabaseHosting
				create={create}
				instanceId={create ? undefined : '11111111-1111-4111-8111-111111111111'}
			/>
		</QueryClientProvider>,
	);
}
afterEach(cleanup);
beforeEach(() => {
	mocks.command.mockReset();
	mocks.command.mockResolvedValue({ data: { id: 'operation' }, error: null });
});
it('prefills the local server and an editable two-word instance name', async () => {
	wrap('instance');
	const name = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Display name' });
	expect(name.value).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
	const server = screen.getByRole('combobox', { name: 'Target server' });
	expect(server.textContent).toContain('Docker host');
	fireEvent.change(name, { target: { value: 'Application PostgreSQL' } });
	fireEvent.click(server);
	fireEvent.click(await screen.findByRole('option', { name: 'Remote server' }));
	expect(server.textContent).toContain('Remote server');
	expect(name.value).toBe('Application PostgreSQL');
});

it('requires a matching name before stopping shared infrastructure and acknowledges dependencies', async () => {
	wrap();
	await screen.findByRole('heading', { name: 'Shared PostgreSQL' });
	fireEvent.click(screen.getByRole('button', { name: 'stop' }));
	const input = await screen.findByRole('textbox', { name: /Type Shared PostgreSQL to confirm/ });
	fireEvent.change(input, { target: { value: 'incorrect' } });
	fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
	await screen.findByText('Instance name does not match');
	expect(mocks.command).not.toHaveBeenCalled();
	fireEvent.change(input, { target: { value: 'Shared PostgreSQL' } });
	fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
	await waitFor(() => expect(mocks.command).toHaveBeenCalledTimes(1));
	expect(mocks.command.mock.calls[0]?.[0].data).toMatchObject({
		command: 'stop',
		acknowledgeDependencies: true,
		instanceId: '11111111-1111-4111-8111-111111111111',
	});
});
it('shows operation admission failures without claiming a queued operation or invented metrics', async () => {
	mocks.command.mockResolvedValue({
		data: null,
		error: { code: 'conflict', message: 'conflict', requestId: 'test' },
	});
	wrap();
	await screen.findByRole('heading', { name: 'Shared PostgreSQL' });
	expect(screen.getByText(/CPU: Unavailable/)).toBeTruthy();
	fireEvent.click(screen.getByRole('button', { name: 'Refresh health' }));
	await screen.findByText('conflict · Request test');
	expect(screen.queryByText('Operation queued.')).toBeNull();
});

it('submits only selected MariaDB privileges through custom permissions', async () => {
	const onSave = vi.fn().mockResolvedValue(undefined);
	render(
		<CustomDatabasePermissions
			engine="mariadb"
			users={[{ id: 'application-user', username: 'application' }]}
			onSave={onSave}
		/>,
	);
	fireEvent.click(screen.getByRole('combobox', { name: 'Custom permission user' }));
	fireEvent.click(await screen.findByRole('option', { name: 'application' }));
	fireEvent.click(screen.getByRole('checkbox', { name: 'SELECT' }));
	fireEvent.click(screen.getByRole('button', { name: 'Apply custom permissions' }));
	await waitFor(() =>
		expect(onSave).toHaveBeenCalledWith('application-user', {
			engine: 'mariadb',
			privileges: ['SELECT'],
		}),
	);
	expect(screen.queryByRole('checkbox', { name: /SUPER|GRANT OPTION/ })).toBeNull();
});

it('partitions logical database views across Overview, Users & Permissions, and Settings tabs', async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const { rerender } = render(
		<QueryClientProvider client={client}>
			<DatabaseHosting databaseId="db-1" tab="users" />
		</QueryClientProvider>,
	);
	await screen.findByRole('heading', { name: 'app_production' });
	expect(
		screen.getByRole('link', { name: 'Users & Permissions' }).getAttribute('aria-current'),
	).toBe('page');
	expect(screen.getByRole('heading', { name: 'Database permissions' })).toBeTruthy();
	expect(screen.queryByRole('heading', { name: 'Delete database' })).toBeNull();

	rerender(
		<QueryClientProvider client={client}>
			<DatabaseHosting databaseId="db-1" tab="settings" />
		</QueryClientProvider>,
	);
	expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBe(
		'page',
	);
	expect(screen.getByRole('heading', { name: 'Private connection' })).toBeTruthy();
	expect(screen.getByRole('heading', { name: 'Delete database' })).toBeTruthy();
	expect(screen.queryByRole('heading', { name: 'Database permissions' })).toBeNull();
});
