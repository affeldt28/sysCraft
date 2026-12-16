// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getUsers: vi.fn(),
	createUser: vi.fn(),
	updateUser: vi.fn(),
	resetUserPassword: vi.fn(),
	deleteUser: vi.fn(),
	getRoles: vi.fn(),
	createRole: vi.fn(),
	updateRole: vi.fn(),
	deleteRole: vi.fn(),
	upsertRoleAssignment: vi.fn(),
	deleteRoleAssignment: vi.fn(),
	getScopedAccess: vi.fn(),
	getProjects: vi.fn(),
	getWebsites: vi.fn(),
}));

vi.mock('@/lib/users.functions', () => ({
	getUsers: mocks.getUsers,
	createUser: mocks.createUser,
	updateUser: mocks.updateUser,
	resetUserPassword: mocks.resetUserPassword,
	deleteUser: mocks.deleteUser,
	getRoles: mocks.getRoles,
	createRole: mocks.createRole,
	updateRole: mocks.updateRole,
	deleteRole: mocks.deleteRole,
	upsertRoleAssignment: mocks.upsertRoleAssignment,
	deleteRoleAssignment: mocks.deleteRoleAssignment,
	getScopedAccess: mocks.getScopedAccess,
}));

vi.mock('@/lib/projects.functions', () => ({
	getProjects: mocks.getProjects,
}));

vi.mock('@/lib/websites.functions', () => ({
	getWebsites: mocks.getWebsites,
}));

vi.mock('@/lib/live-context', () => ({
	useRuntime: () => ({
		user: {
			id: 'admin-1',
			name: 'Admin',
			email: 'admin@syscraft.test',
			role: 'admin',
			roleName: 'Administrator',
			isAdmin: true,
			permissions: ['users.manage', 'settings.manage'],
		},
	}),
}));

vi.mock('@/components/shared/ui', async (original) => ({
	...(await original<typeof import('@/components/shared/ui')>()),
	NavLink: ({
		children,
		href,
		...props
	}: {
		children: ReactNode;
		href?: string;
	} & Record<string, unknown>) => (
		<a href={href} {...props}>
			{children}
		</a>
	),
	Tabs: () => null,
	useFeedback: () => ({
		notify: vi.fn(),
		confirm: vi.fn(),
	}),
}));

import { ScopedAccessCard } from '@/components/scoped-access-card';
import { UsersAndRolesPage } from './users-roles';

const wrap = (node: ReactNode) =>
	render(
		<QueryClientProvider
			client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
		>
			{node}
		</QueryClientProvider>,
	);

describe('UsersAndRolesPage', () => {
	afterEach(cleanup);

	beforeEach(() => {
		for (const fn of Object.values(mocks)) fn.mockReset();
		mocks.getUsers.mockResolvedValue({
			data: [
				{
					id: 'admin-1',
					name: 'Admin',
					email: 'admin@syscraft.test',
					role: 'admin',
					roleName: 'Administrator',
					disabled: false,
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
					assignments: [],
				},
				{
					id: 'user-2',
					name: 'Alice Webmaster',
					email: 'alice@syscraft.test',
					role: 'member',
					roleName: 'Scoped User',
					disabled: false,
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
					assignments: [],
				},
			],
			error: null,
		});
		mocks.getRoles.mockResolvedValue({
			data: [
				{
					id: 'admin',
					slug: 'admin',
					name: 'Administrator',
					description: 'Full access',
					isSystem: true,
					permissions: ['users.manage', 'websites.manage'],
					userCount: 1,
					assignmentCount: 0,
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
				},
				{
					id: 'webmaster',
					slug: 'webmaster',
					name: 'Webmaster',
					description: 'Website hosting role',
					isSystem: true,
					permissions: ['projects.read', 'websites.read', 'websites.manage'],
					userCount: 0,
					assignmentCount: 0,
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
				},
				{
					id: 'member',
					slug: 'member',
					name: 'Scoped User',
					description: 'Scoped only',
					isSystem: true,
					permissions: [],
					userCount: 1,
					assignmentCount: 0,
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
				},
			],
			error: null,
		});
		mocks.getProjects.mockResolvedValue({
			data: [
				{
					id: '11111111-1111-4111-8111-111111111111',
					name: 'Agency Workspace',
					slug: 'agency-workspace',
					description: '',
					serverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
					status: 'active',
					domainCount: 1,
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
					websites: [],
				},
			],
			error: null,
		});
		mocks.getWebsites.mockResolvedValue({
			data: [
				{
					id: '22222222-2222-4222-8222-222222222222',
					name: 'marketing-wp',
					type: 'wordpress',
					title: 'Marketing WP',
					description: '',
					primaryDomain: 'marketing.example',
					serverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
					projectId: '11111111-1111-4111-8111-111111111111',
					sourceWebsiteId: null,
					environmentKind: 'production',
					lastSyncedAt: null,
					stagingConfig: null,
					runtime: {
						type: 'default-nginx',
						cpu_cores: 1,
						memory_mib: 256,
						restart_policy: 'unless-stopped',
					},
					desiredState: 'running',
					observedState: 'running',
					provisioningStatus: 'Succeeded',
					createdAt: '2026-12-16T00:00:00.000Z',
					updatedAt: '2026-12-16T00:00:00.000Z',
					lastDeploymentAt: null,
					observation: null,
					serverName: 'Local',
				},
			],
			error: null,
		});
		mocks.createUser.mockResolvedValue({ data: { id: 'user-3' }, error: null });
		mocks.createRole.mockResolvedValue({ data: { id: 'role-3' }, error: null });
		mocks.upsertRoleAssignment.mockResolvedValue({ data: { id: 'assign-1' }, error: null });
		mocks.getScopedAccess.mockResolvedValue({
			data: {
				scopeType: 'website',
				targetId: '22222222-2222-4222-8222-222222222222',
				direct: [],
				inherited: [
					{
						id: 'assign-proj-1',
						userId: 'user-2',
						userName: 'Alice Webmaster',
						userEmail: 'alice@syscraft.test',
						roleId: 'webmaster',
						roleSlug: 'webmaster',
						roleName: 'Webmaster',
						scopeType: 'project',
						projectId: '11111111-1111-4111-8111-111111111111',
						projectName: 'Agency Workspace',
						websiteId: null,
						websiteName: null,
						websiteDomain: null,
						inheritedFromProject: true,
						createdAt: '2026-12-16T00:00:00.000Z',
						updatedAt: '2026-12-16T00:00:00.000Z',
					},
				],
			},
			error: null,
		});
	});

	it('creates users, switches to roles view, creates custom roles, and assigns scoped project access', async () => {
		wrap(<UsersAndRolesPage />);
		expect(await screen.findByText('Alice Webmaster')).toBeTruthy();

		// Open Create user modal and submit
		fireEvent.click(screen.getByRole('button', { name: 'Create user' }));
		fireEvent.change(await screen.findByPlaceholderText('Jane Webmaster'), {
			target: { value: 'Bob Builder' },
		});
		fireEvent.change(screen.getByPlaceholderText('jane@example.com'), {
			target: { value: 'bob@syscraft.test' },
		});
		fireEvent.click(screen.getAllByRole('button', { name: 'Create user' }).at(-1)!);

		await waitFor(() => {
			expect(mocks.createUser).toHaveBeenCalledWith({
				data: expect.objectContaining({
					name: 'Bob Builder',
					email: 'bob@syscraft.test',
					role: 'member',
				}),
			});
		});

		// Switch to Roles & Permissions and create a custom role
		fireEvent.click(screen.getByRole('button', { name: /Roles & Permissions/i }));
		expect(await screen.findByText('Webmaster')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
		fireEvent.change(await screen.findByPlaceholderText('Content Editor'), {
			target: { value: 'Site Editor' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Create role' }));

		await waitFor(() => {
			expect(mocks.createRole).toHaveBeenCalledWith({
				data: expect.objectContaining({
					slug: 'site-editor',
					name: 'Site Editor',
					permissions: ['projects.read', 'websites.read'],
				}),
			});
		});
	});

	it('renders inherited project access on a website and assigns a single-site role override', async () => {
		wrap(
			<ScopedAccessCard
				scopeType="website"
				targetId="22222222-2222-4222-8222-222222222222"
			/>,
		);
		expect(await screen.findByText('Inherited from project')).toBeTruthy();
		expect(screen.getByText('Alice Webmaster')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Assign role' }));
		await waitFor(() => {
			expect(mocks.upsertRoleAssignment).toHaveBeenCalledWith({
				data: {
					userId: 'user-2',
					roleId: 'webmaster',
					scopeType: 'website',
					websiteId: '22222222-2222-4222-8222-222222222222',
				},
			});
		});
	});
});
