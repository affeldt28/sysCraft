// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	navigate: vi.fn(),
	createProject: vi.fn(),
	updateProject: vi.fn(),
	deleteProject: vi.fn(),
	project: {
		id: 'proj-1',
		name: 'Client Workspace',
		slug: 'client-workspace',
		description: 'Workspace for client domains',
		serverId: 'local-1',
		serverName: 'Local host',
		status: 'active',
		domainCount: 0,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		websites: [] as unknown[],
	},
	servers: [
		{
			server: {
				id: 'local-1',
				name: 'Local host',
				hostname: 'panel.localhost',
				status: 'Connected',
				isLocal: true,
			},
		},
	],
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('@/lib/infrastructure.functions', () => ({
	getInfrastructure: async () => ({ data: { servers: mocks.servers }, error: null }),
}));
vi.mock('@/lib/projects.functions', () => ({
	getProjects: async () => ({ data: [mocks.project], error: null }),
	getProject: async () => ({ data: mocks.project, error: null }),
	createProject: mocks.createProject,
	updateProject: mocks.updateProject,
	deleteProject: mocks.deleteProject,
}));
vi.mock('@/components/shared/ui', async (original) => ({
	...(await original<typeof import('@/components/shared/ui')>()),
	Card: ({ title, children }: { title?: string; children: ReactNode }) => (
		<section>
			{title && <h2>{title}</h2>}
			{children}
		</section>
	),
	PageHeader: ({ title, children }: { title: string; children?: ReactNode }) => (
		<header>
			<h1>{title}</h1>
			{children}
		</header>
	),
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
	DataTable: ({ rows }: { rows: unknown[] }) => (
		<div data-testid="table-count">{rows.length}</div>
	),
}));

import { CreateProjectPage, ProjectDetailPage } from './projects';

const wrapper = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider
		client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
	>
		{children}
	</QueryClientProvider>
);

afterEach(cleanup);

beforeEach(() => {
	mocks.navigate.mockReset();
	mocks.createProject.mockReset();
	mocks.createProject.mockResolvedValue({ data: { id: 'proj-new' }, error: null });
	mocks.updateProject.mockReset();
	mocks.deleteProject.mockReset();
});

describe('Projects UI', () => {
	it('creates a project without requiring a domain and auto-selects local server', async () => {
		render(<CreateProjectPage />, { wrapper });

		fireEvent.change(screen.getByLabelText('Project name'), {
			target: { value: 'No Domain Project' },
		});
		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Default server' }).textContent).toContain(
				'Local host',
			),
		);
		fireEvent.submit(screen.getByRole('button', { name: 'Create project' }).closest('form')!);

		await waitFor(() => expect(mocks.createProject).toHaveBeenCalledOnce());
		expect(mocks.createProject.mock.calls[0]?.[0].data).toEqual({
			name: 'No Domain Project',
			description: '',
			serverId: 'local-1',
		});
		expect(mocks.navigate).toHaveBeenCalledWith({
			to: '/projects/$projectId',
			params: { projectId: 'proj-new' },
		});
	});

	it('renders a single Add domain & deploy service button that opens /websites/new with the project prefilled', async () => {
		render(<ProjectDetailPage id="proj-1" />, { wrapper });

		const addButton = await screen.findByRole('button', {
			name: /Add domain & deploy service/i,
		});
		expect(screen.queryByRole('radiogroup', { name: 'Domain service' })).toBeNull();
		expect(screen.queryByLabelText('Domain name')).toBeNull();

		fireEvent.click(addButton);
		expect(mocks.navigate).toHaveBeenCalledWith({
			to: '/websites/new',
			search: { projectId: 'proj-1' },
		});
	});
});
