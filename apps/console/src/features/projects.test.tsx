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
	addWebsite: vi.fn(),
	defaultDomain: '',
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
	getPreferences: async () => ({
		data: { appName: 'SysCraft', defaultDomain: mocks.defaultDomain, endpoints: [] },
		error: null,
	}),
}));
vi.mock('@/lib/projects.functions', () => ({
	getProjects: async () => ({ data: [mocks.project], error: null }),
	getProject: async () => ({ data: mocks.project, error: null }),
	createProject: mocks.createProject,
	updateProject: mocks.updateProject,
	deleteProject: mocks.deleteProject,
}));
vi.mock('@/lib/websites.functions', () => ({
	addWebsite: mocks.addWebsite,
}));
vi.mock('@/components/shared/ui', () => ({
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
	NavLink: ({ children, href }: { children: ReactNode; href: string }) => (
		<a href={href}>{children}</a>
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
	mocks.defaultDomain = '';
	mocks.createProject.mockReset();
	mocks.createProject.mockResolvedValue({ data: { id: 'proj-new' }, error: null });
	mocks.updateProject.mockReset();
	mocks.deleteProject.mockReset();
	mocks.addWebsite.mockReset();
	mocks.addWebsite.mockResolvedValue({
		data: { id: 'site-1', name: 'portal.localhost', primaryDomain: 'portal.localhost' },
		error: null,
	});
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

	it('defaults adding a project domain to Default Nginx site and deploys immediately', async () => {
		render(<ProjectDetailPage id="proj-1" />, { wrapper });

		const defaultOption = await screen.findByRole('radio', { name: /Default Nginx site/i });
		expect(defaultOption.getAttribute('aria-checked')).toBe('true');

		fireEvent.change(screen.getByLabelText('Domain name'), {
			target: { value: 'portal.localhost' },
		});
		fireEvent.submit(screen.getByRole('button', { name: 'Add domain' }).closest('form')!);

		await waitFor(() => expect(mocks.addWebsite).toHaveBeenCalledOnce());
		expect(mocks.addWebsite.mock.calls[0]?.[0].data).toMatchObject({
			projectId: 'proj-1',
			serverId: 'local-1',
			hostname: 'portal.localhost',
			runtime: { type: 'default-nginx' },
		});
	});

	it('prefills <random>.<defaultDomain> in ProjectDetailPage when a default website domain is configured', async () => {
		mocks.defaultDomain = 'mydomain.com';
		render(<ProjectDetailPage id="proj-1" />, { wrapper });

		const domainInput = (await screen.findByLabelText('Domain name')) as HTMLInputElement;
		await waitFor(() => expect(domainInput.value).toMatch(/^[a-z0-9]{6}\.mydomain\.com$/));
		const generatedHostname = domainInput.value;

		fireEvent.submit(screen.getByRole('button', { name: 'Add domain' }).closest('form')!);
		await waitFor(() => expect(mocks.addWebsite).toHaveBeenCalledOnce());
		expect(mocks.addWebsite.mock.calls[0]?.[0].data).toMatchObject({
			projectId: 'proj-1',
			hostname: generatedHostname,
			runtime: { type: 'default-nginx' },
		});
	});
});
