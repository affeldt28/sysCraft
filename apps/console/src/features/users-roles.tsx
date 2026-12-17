import {
	PERMISSION_CATALOG,
	type Permission,
	type PermissionGroup,
	type PublicRole,
	type PublicUserSummary,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useMemo, useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	Modal,
	PageHeader,
	Tabs,
	useFeedback,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Plus, RefreshCw, ShieldCheck, User, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { visibleSettingsTabs } from '@/features/about';
import { useRuntime } from '@/lib/live-context';
import { getProjects } from '@/lib/projects.functions';
import { unwrap } from '@/lib/providers';
import {
	createRole,
	createUser,
	deleteRole,
	deleteRoleAssignment,
	deleteUser,
	getRoles,
	getUsers,
	resetUserPassword,
	updateRole,
	updateUser,
	upsertRoleAssignment,
} from '@/lib/users.functions';
import { getWebsites } from '@/lib/websites.functions';

const PERMISSION_GROUPS: PermissionGroup[] = [
	'Websites',
	'Projects',
	'Databases & Backups',
	'Infrastructure & Security',
	'Administration',
];

function generateSecurePassword(length = 18): string {
	const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

function slugifyRoleName(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^[^a-z]+/, '')
		.replace(/-+$/g, '')
		.slice(0, 40);
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
	return (
		<label className="block space-y-1.5 text-sm">
			<span className="font-medium text-foreground">{label}</span>
			{children}
			{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
		</label>
	);
}

function PermissionSelector({
	selected,
	onChange,
	allowUserManagement,
}: {
	selected: Permission[];
	onChange: (next: Permission[]) => void;
	allowUserManagement: boolean;
}) {
	const chosen = useMemo(() => new Set(selected), [selected]);

	function toggle(permission: Permission) {
		const next = new Set(chosen);
		if (next.has(permission)) next.delete(permission);
		else next.add(permission);
		onChange([...next]);
	}

	function toggleGroup(group: PermissionGroup) {
		const items = PERMISSION_CATALOG.filter(
			(item) =>
				item.group === group && (allowUserManagement || item.permission !== 'users.manage'),
		).map((item) => item.permission);
		const allSelected = items.every((p) => chosen.has(p));
		const next = new Set(chosen);
		for (const p of items) {
			if (allSelected) next.delete(p);
			else next.add(p);
		}
		onChange([...next]);
	}

	return (
		<div className="max-h-[340px] space-y-4 overflow-y-auto pr-1">
			{PERMISSION_GROUPS.map((group) => {
				const entries = PERMISSION_CATALOG.filter((item) => item.group === group);
				return (
					<div key={group} className="rounded-md border p-3">
						<div className="mb-2 flex items-center justify-between">
							<p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
								{group}
							</p>
							<Button
								type="button"
								variant="ghost"
								className="h-auto px-2 py-0.5 text-xs"
								onClick={() => toggleGroup(group)}
							>
								Toggle group
							</Button>
						</div>
						<div className="space-y-2">
							{entries.map((item) => {
								const disabled =
									!allowUserManagement && item.permission === 'users.manage';
								return (
									<label
										key={item.permission}
										className="flex items-start gap-2.5 text-xs"
									>
										<Input
											type="checkbox"
											disabled={disabled}
											checked={chosen.has(item.permission)}
											onChange={() => toggle(item.permission)}
										/>
										<span className="leading-snug">
											<span className="font-medium text-foreground">
												{item.label}
											</span>{' '}
											<code className="text-muted-foreground">
												({item.permission})
											</code>
											<span className="block text-muted-foreground">
												{item.description}
											</span>
										</span>
									</label>
								);
							})}
						</div>
					</div>
				);
			})}
		</div>
	);
}

export function UsersAndRolesPage() {
	const { user: currentUser } = useRuntime();
	const canManageUsers = Boolean(
		currentUser?.isAdmin || currentUser?.permissions?.includes('users.manage'),
	);
	const cache = useQueryClient();
	const { notify, confirm } = useFeedback();

	const [section, setSection] = useState<'users' | 'roles'>('users');

	const usersQuery = useQuery({
		queryKey: ['rbac-users'],
		enabled: canManageUsers,
		queryFn: async () => unwrap(await getUsers()),
	});
	const rolesQuery = useQuery({
		queryKey: ['rbac-roles'],
		enabled: canManageUsers,
		queryFn: async () => unwrap(await getRoles()),
	});
	const projectsQuery = useQuery({
		queryKey: ['projects'],
		enabled: canManageUsers,
		queryFn: async () => unwrap(await getProjects()),
	});
	const websitesQuery = useQuery({
		queryKey: ['websites'],
		enabled: canManageUsers,
		queryFn: async () => unwrap(await getWebsites()),
	});

	const allRoles = rolesQuery.data ?? [];
	const assignableGlobalRoles = currentUser?.isAdmin
		? allRoles
		: allRoles.filter((r) => r.slug !== 'admin');
	const assignableScopedRoles = allRoles.filter((r) => r.slug !== 'admin');

	// Create User modal state
	const [createOpen, setCreateOpen] = useState(false);
	const [newName, setNewName] = useState('');
	const [newEmail, setNewEmail] = useState('');
	const [newPassword, setNewPassword] = useState(() => generateSecurePassword());
	const [newGlobalRole, setNewGlobalRole] = useState('member');

	// Edit User modal state
	const [editingUser, setEditingUser] = useState<PublicUserSummary | null>(null);
	const [editName, setEditName] = useState('');
	const [editEmail, setEditEmail] = useState('');
	const [editRole, setEditRole] = useState('member');

	// Reset Password modal state
	const [resetTarget, setResetTarget] = useState<PublicUserSummary | null>(null);
	const [resetPassword, setResetPassword] = useState('');

	// Scoped Access modal state
	const [accessUserId, setAccessUserId] = useState<string | null>(null);
	const [scopeType, setScopeType] = useState<'project' | 'website'>('project');
	const [targetId, setTargetId] = useState('');
	const [scopedRoleId, setScopedRoleId] = useState('webmaster');

	// Create / Edit Role modal state
	const [roleModalOpen, setRoleModalOpen] = useState(false);
	const [editingRole, setEditingRole] = useState<PublicRole | null>(null);
	const [roleName, setRoleName] = useState('');
	const [roleSlug, setRoleSlug] = useState('');
	const [roleSlugTouched, setRoleSlugTouched] = useState(false);
	const [roleDescription, setRoleDescription] = useState('');
	const [rolePermissions, setRolePermissions] = useState<Permission[]>([
		'projects.read',
		'websites.read',
	]);

	const refreshRbac = async () => {
		await Promise.all([
			cache.invalidateQueries({ queryKey: ['rbac-users'] }),
			cache.invalidateQueries({ queryKey: ['rbac-roles'] }),
			cache.invalidateQueries({ queryKey: ['scoped-access'] }),
		]);
	};

	const createUserMut = useMutation({
		mutationFn: async () =>
			unwrap(
				await createUser({
					data: {
						name: newName.trim(),
						email: newEmail.trim().toLowerCase(),
						password: newPassword,
						role: newGlobalRole,
					},
				}),
			),
		onSuccess: async () => {
			await refreshRbac();
			setCreateOpen(false);
			setNewName('');
			setNewEmail('');
			setNewPassword(generateSecurePassword());
			setNewGlobalRole('member');
			notify('User created.');
		},
	});

	const updateUserMut = useMutation({
		mutationFn: async (payload: {
			id: string;
			name?: string;
			email?: string;
			role?: string;
			disabled?: boolean;
		}) => unwrap(await updateUser({ data: payload })),
		onSuccess: async () => {
			await refreshRbac();
			setEditingUser(null);
			notify('User updated.');
		},
	});

	const resetPasswordMut = useMutation({
		mutationFn: async () => {
			if (!resetTarget) throw new Error('Select a user.');
			return unwrap(
				await resetUserPassword({ data: { id: resetTarget.id, password: resetPassword } }),
			);
		},
		onSuccess: async () => {
			await refreshRbac();
			setResetTarget(null);
			setResetPassword('');
			notify('Password updated and existing sessions revoked.');
		},
	});

	const deleteUserMut = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteUser({ data: { id } })),
		onSuccess: async () => {
			await refreshRbac();
			notify('User deleted.');
		},
	});

	const assignScopeMut = useMutation({
		mutationFn: async () => {
			if (!accessUserId || !targetId) {
				throw new Error('Select a project or website target.');
			}
			const data =
				scopeType === 'project'
					? {
							userId: accessUserId,
							roleId: scopedRoleId,
							scopeType: 'project' as const,
							projectId: targetId,
						}
					: {
							userId: accessUserId,
							roleId: scopedRoleId,
							scopeType: 'website' as const,
							websiteId: targetId,
						};
			return unwrap(await upsertRoleAssignment({ data }));
		},
		onSuccess: async () => {
			await refreshRbac();
			notify('Scoped role assignment saved.');
		},
	});

	const removeAssignmentMut = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteRoleAssignment({ data: { id } })),
		onSuccess: async () => {
			await refreshRbac();
			notify('Scoped assignment removed.');
		},
	});

	const saveRoleMut = useMutation({
		mutationFn: async () => {
			if (editingRole) {
				return unwrap(
					await updateRole({
						data: {
							id: editingRole.id,
							name: roleName.trim(),
							description: roleDescription.trim(),
							permissions: rolePermissions,
						},
					}),
				);
			}
			return unwrap(
				await createRole({
					data: {
						slug: roleSlug.trim().toLowerCase(),
						name: roleName.trim(),
						description: roleDescription.trim(),
						permissions: rolePermissions,
					},
				}),
			);
		},
		onSuccess: async () => {
			await refreshRbac();
			setRoleModalOpen(false);
			setEditingRole(null);
			notify(editingRole ? 'Role updated.' : 'Role created.');
		},
	});

	const deleteRoleMut = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteRole({ data: { id } })),
		onSuccess: async () => {
			await refreshRbac();
			notify('Role deleted.');
		},
	});

	const tabs = visibleSettingsTabs(currentUser);
	const effectiveTabs = tabs.some((item) => item.href === '/settings/users')
		? tabs
		: [...tabs, { label: 'Users & Roles', href: '/settings/users' }];

	const accessUser = (usersQuery.data ?? []).find((u) => u.id === accessUserId) ?? null;
	const projectTargets = projectsQuery.data ?? [];
	const websiteTargets = websitesQuery.data ?? [];

	function openAccessModal(u: PublicUserSummary) {
		setAccessUserId(u.id);
		setScopeType('project');
		setTargetId(projectTargets[0]?.id ?? '');
		setScopedRoleId('webmaster');
	}

	function openCreateRole() {
		setEditingRole(null);
		setRoleName('');
		setRoleSlug('');
		setRoleSlugTouched(false);
		setRoleDescription('');
		setRolePermissions(['projects.read', 'websites.read']);
		setRoleModalOpen(true);
	}

	function openEditRole(role: PublicRole) {
		setEditingRole(role);
		setRoleName(role.name);
		setRoleSlug(role.slug);
		setRoleSlugTouched(true);
		setRoleDescription(role.description);
		setRolePermissions([...role.permissions]);
		setRoleModalOpen(true);
	}

	if (!canManageUsers && currentUser) {
		return (
			<>
				<PageHeader
					title="Users & Roles"
					description="Manage console accounts, custom permission roles, and per-project or per-website access."
				/>
				<Tabs items={tabs} active="/settings/users" />
				<Card title="Permission required">
					<p className="text-sm text-muted-foreground">
						Your account does not hold the <code>users.manage</code> permission.
					</p>
				</Card>
			</>
		);
	}

	return (
		<>
			<PageHeader
				title="Users & Roles"
				description="Create console users, customize roles & permissions, and assign Webmaster or custom roles per project or single website."
			>
				{section === 'users' ? (
					<Button
						type="button"
						onClick={() => {
							setNewPassword(generateSecurePassword());
							setCreateOpen(true);
						}}
					>
						<Plus size={14} aria-hidden="true" />
						Create user
					</Button>
				) : (
					<Button type="button" onClick={openCreateRole}>
						<Plus size={14} aria-hidden="true" />
						Create role
					</Button>
				)}
			</PageHeader>
			<Tabs items={effectiveTabs} active="/settings/users" />

			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					variant={section === 'users' ? 'default' : 'outline'}
					onClick={() => setSection('users')}
				>
					<User size={14} aria-hidden="true" />
					Users ({usersQuery.data?.length ?? 0})
				</Button>
				<Button
					type="button"
					variant={section === 'roles' ? 'default' : 'outline'}
					onClick={() => setSection('roles')}
				>
					<ShieldCheck size={14} aria-hidden="true" />
					Roles &amp; Permissions ({allRoles.length})
				</Button>
			</div>

			{(usersQuery.error || rolesQuery.error) && (
				<p role="alert" className="text-sm text-destructive">
					{usersQuery.error?.message ?? rolesQuery.error?.message}
				</p>
			)}

			{section === 'users' ? (
				<DataTable
					rows={usersQuery.data ?? []}
					searchLabel="Search users"
					empty="No users found."
					columns={[
						{
							key: 'name',
							label: 'User',
							value: (row) => `${row.name} ${row.email}`,
							render: (row) => (
								<div>
									<p className="font-medium text-foreground">{row.name}</p>
									<p className="text-xs text-muted-foreground">{row.email}</p>
								</div>
							),
						},
						{
							key: 'role',
							label: 'Global role',
							value: (row) => row.roleName,
							render: (row) => <Badge status={row.roleName} />,
						},
						{
							key: 'assignments',
							label: 'Project & site access',
							value: (row) =>
								row.assignments
									.map(
										(a) =>
											`${a.roleName} ${a.projectName ?? a.websiteName ?? ''}`,
									)
									.join(' '),
							render: (row) =>
								row.role === 'admin' ? (
									<span className="text-xs text-muted-foreground">
										All projects &amp; websites
									</span>
								) : row.assignments.length === 0 ? (
									<span className="text-xs text-muted-foreground">
										Global role only
									</span>
								) : (
									<div className="flex flex-wrap gap-1.5">
										{row.assignments.map((a) => (
											<span
												key={a.id}
												className="inline-flex items-center rounded border bg-muted/40 px-2 py-0.5 text-xs"
											>
												{a.roleName} ·{' '}
												{a.scopeType === 'project'
													? `Project: ${a.projectName ?? a.projectId}`
													: `Site: ${a.websiteName ?? a.websiteDomain ?? a.websiteId}`}
											</span>
										))}
									</div>
								),
						},
						{
							key: 'status',
							label: 'Status',
							value: (row) => (row.disabled ? 'Disabled' : 'Enabled'),
							render: (row) => (
								<Badge status={row.disabled ? 'Disabled' : 'Active'} />
							),
						},
					]}
					actions={(row) => [
						...(row.role !== 'admin'
							? [
									{
										label: 'Manage project & site access',
										onClick: () => openAccessModal(row),
									},
								]
							: []),
						{
							label: 'Edit user',
							onClick: () => {
								setEditingUser(row);
								setEditName(row.name);
								setEditEmail(row.email);
								setEditRole(row.role);
							},
						},
						{
							label: 'Reset password',
							onClick: () => {
								setResetTarget(row);
								setResetPassword(generateSecurePassword());
							},
						},
						{
							label: row.disabled ? 'Enable account' : 'Disable account',
							disabled: row.id === currentUser?.id,
							onClick: () =>
								updateUserMut.mutate({ id: row.id, disabled: !row.disabled }),
						},
						{
							label: 'Delete user',
							danger: true,
							disabled: row.id === currentUser?.id,
							onClick: () =>
								confirm({
									title: `Delete ${row.name}?`,
									message:
										'All active sessions and scoped role assignments for this user will be permanently removed.',
									label: 'Delete user',
									action: async () => {
										await deleteUserMut.mutateAsync(row.id);
									},
								}),
						},
					]}
				/>
			) : (
				<DataTable
					rows={allRoles}
					searchLabel="Search roles"
					empty="No roles found."
					columns={[
						{
							key: 'name',
							label: 'Role',
							value: (row) => `${row.name} ${row.slug}`,
							render: (row) => (
								<div>
									<p className="font-medium text-foreground">{row.name}</p>
									<p className="font-mono text-xs text-muted-foreground">
										{row.slug}
									</p>
								</div>
							),
						},
						{
							key: 'type',
							label: 'Type',
							value: (row) => (row.isSystem ? 'Built-in' : 'Custom'),
							render: (row) => (
								<Badge
									status={row.isSystem ? 'System' : 'Custom'}
									tone={row.isSystem ? 'info' : 'neutral'}
								/>
							),
						},
						{
							key: 'permissions',
							label: 'Permissions',
							value: (row) => row.permissions.join(', '),
							render: (row) => (
								<div className="max-w-md space-y-1">
									<p className="text-xs text-muted-foreground">
										{row.description || 'No description'}
									</p>
									<p className="font-mono text-xs">
										{row.slug === 'admin'
											? 'All permissions'
											: row.permissions.length === 0
												? 'Scoped access only (0 global permissions)'
												: `${row.permissions.length} permissions: ${row.permissions.slice(0, 4).join(', ')}${row.permissions.length > 4 ? ` +${row.permissions.length - 4}` : ''}`}
									</p>
								</div>
							),
						},
						{
							key: 'usage',
							label: 'Usage',
							value: (row) => `${row.userCount} users ${row.assignmentCount} scoped`,
							render: (row) => (
								<span className="text-xs text-muted-foreground">
									{row.userCount} global · {row.assignmentCount} scoped
								</span>
							),
						},
					]}
					actions={(row) => [
						{
							label: 'Edit permissions',
							disabled: row.slug === 'admin',
							onClick: () => openEditRole(row),
						},
						...(!row.isSystem
							? [
									{
										label: 'Delete role',
										danger: true,
										disabled: row.userCount > 0 || row.assignmentCount > 0,
										onClick: () =>
											confirm({
												title: `Delete role "${row.name}"?`,
												message:
													'Custom roles must have zero assigned users or scoped assignments before deletion.',
												label: 'Delete role',
												action: async () => {
													await deleteRoleMut.mutateAsync(row.id);
												},
											}),
									},
								]
							: []),
					]}
				/>
			)}

			<Modal
				open={createOpen}
				onOpenChange={setCreateOpen}
				title="Create user"
				description="Provision a console user with a global default role (use Scoped User for project- or website-only access)."
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						createUserMut.mutate();
					}}
				>
					<Field label="Name">
						<Input
							required
							value={newName}
							onChange={(event) => setNewName(event.target.value)}
							placeholder="Jane Webmaster"
						/>
					</Field>
					<Field label="Email">
						<Input
							required
							type="email"
							value={newEmail}
							onChange={(event) => setNewEmail(event.target.value)}
							placeholder="jane@example.com"
						/>
					</Field>
					<Field label="Password" hint="Minimum 12 characters.">
						<div className="flex gap-2">
							<Input
								required
								minLength={12}
								maxLength={128}
								value={newPassword}
								onChange={(event) => setNewPassword(event.target.value)}
							/>
							<Button
								type="button"
								variant="outline"
								onClick={() => setNewPassword(generateSecurePassword())}
							>
								<RefreshCw size={14} aria-hidden="true" />
								Generate
							</Button>
						</div>
					</Field>
					<Field
						label="Global role"
						hint="Scoped User grants no global access; assign projects or websites after creation."
					>
						<SearchableSelect
							aria-label="Global role"
							value={newGlobalRole}
							onChange={(event) => setNewGlobalRole(event.target.value)}
						>
							{assignableGlobalRoles.map((r) => (
								<option key={r.id} value={r.slug}>
									{r.name}
								</option>
							))}
						</SearchableSelect>
					</Field>
					{createUserMut.error && (
						<p role="alert" className="text-xs text-destructive">
							{createUserMut.error.message}
						</p>
					)}
					<div className="flex justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={() => setCreateOpen(false)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={createUserMut.isPending}>
							{createUserMut.isPending ? 'Creating…' : 'Create user'}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(editingUser)}
				onOpenChange={(open) => {
					if (!open) setEditingUser(null);
				}}
				title={`Edit ${editingUser?.name ?? 'user'}`}
				description="Update profile details or change the user's global fallback role."
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (!editingUser) return;
						updateUserMut.mutate({
							id: editingUser.id,
							name: editName.trim(),
							email: editEmail.trim().toLowerCase(),
							role: editRole,
						});
					}}
				>
					<Field label="Name">
						<Input
							required
							value={editName}
							onChange={(event) => setEditName(event.target.value)}
						/>
					</Field>
					<Field label="Email">
						<Input
							required
							type="email"
							value={editEmail}
							onChange={(event) => setEditEmail(event.target.value)}
						/>
					</Field>
					<Field label="Global role">
						<SearchableSelect
							aria-label="Edit global role"
							value={editRole}
							disabled={editingUser?.id === currentUser?.id}
							onChange={(event) => setEditRole(event.target.value)}
						>
							{assignableGlobalRoles.map((r) => (
								<option key={r.id} value={r.slug}>
									{r.name}
								</option>
							))}
						</SearchableSelect>
					</Field>
					{updateUserMut.error && (
						<p role="alert" className="text-xs text-destructive">
							{updateUserMut.error.message}
						</p>
					)}
					<div className="flex justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={() => setEditingUser(null)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={updateUserMut.isPending}>
							{updateUserMut.isPending ? 'Saving…' : 'Save changes'}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(resetTarget)}
				onOpenChange={(open) => {
					if (!open) setResetTarget(null);
				}}
				title={`Reset password for ${resetTarget?.name ?? 'user'}`}
				description="Sets a new credential password and revokes any active browser sessions for this user."
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						resetPasswordMut.mutate();
					}}
				>
					<Field label="New password" hint="Minimum 12 characters.">
						<div className="flex gap-2">
							<Input
								required
								minLength={12}
								maxLength={128}
								value={resetPassword}
								onChange={(event) => setResetPassword(event.target.value)}
							/>
							<Button
								type="button"
								variant="outline"
								onClick={() => setResetPassword(generateSecurePassword())}
							>
								<RefreshCw size={14} aria-hidden="true" />
								Generate
							</Button>
						</div>
					</Field>
					{resetPasswordMut.error && (
						<p role="alert" className="text-xs text-destructive">
							{resetPasswordMut.error.message}
						</p>
					)}
					<div className="flex justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={() => setResetTarget(null)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={resetPasswordMut.isPending}>
							{resetPasswordMut.isPending ? 'Updating…' : 'Reset password'}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(accessUser)}
				onOpenChange={(open) => {
					if (!open) setAccessUserId(null);
				}}
				title={`Project & site access · ${accessUser?.name ?? ''}`}
				description="Assign different roles per project or override a specific website. Website assignments take precedence over project roles."
			>
				<div className="space-y-5">
					<div className="space-y-2">
						<p className="text-xs font-medium text-muted-foreground">
							Current assignments
						</p>
						{!accessUser || accessUser.assignments.length === 0 ? (
							<p className="rounded-md border p-3 text-xs text-muted-foreground">
								No project or website assignments yet. This user currently inherits
								their global role ({accessUser?.roleName}).
							</p>
						) : (
							<div className="divide-y rounded-md border">
								{accessUser.assignments.map((assignment) => (
									<div
										key={assignment.id}
										className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
									>
										<div>
											<p className="font-medium text-foreground">
												{assignment.scopeType === 'project'
													? `Project: ${assignment.projectName ?? assignment.projectId}`
													: `Website: ${assignment.websiteName ?? assignment.websiteDomain ?? assignment.websiteId}`}
											</p>
											<p className="text-muted-foreground">
												Role: {assignment.roleName}
											</p>
										</div>
										<Button
											type="button"
											variant="outline"
											disabled={removeAssignmentMut.isPending}
											onClick={() =>
												removeAssignmentMut.mutate(assignment.id)
											}
										>
											<X size={13} aria-hidden="true" />
											Remove
										</Button>
									</div>
								))}
							</div>
						)}
					</div>

					<form
						className="space-y-3 border-t pt-4"
						onSubmit={(event) => {
							event.preventDefault();
							assignScopeMut.mutate();
						}}
					>
						<div className="flex gap-2">
							<Button
								type="button"
								variant={scopeType === 'project' ? 'default' : 'outline'}
								onClick={() => {
									setScopeType('project');
									setTargetId(projectTargets[0]?.id ?? '');
								}}
							>
								Project scope
							</Button>
							<Button
								type="button"
								variant={scopeType === 'website' ? 'default' : 'outline'}
								onClick={() => {
									setScopeType('website');
									setTargetId(websiteTargets[0]?.id ?? '');
								}}
							>
								Single website
							</Button>
						</div>

						<Field label={scopeType === 'project' ? 'Project' : 'Website'}>
							<SearchableSelect
								aria-label="Assignment target"
								value={targetId}
								onChange={(event) => setTargetId(event.target.value)}
								required
							>
								<option value="">
									Select {scopeType === 'project' ? 'project' : 'website'}
								</option>
								{scopeType === 'project'
									? projectTargets.map((proj) => (
											<option key={proj.id} value={proj.id}>
												{proj.name} ({proj.slug})
											</option>
										))
									: websiteTargets.map((site) => (
											<option key={site.id} value={site.id}>
												{site.name} · {site.primaryDomain}
											</option>
										))}
							</SearchableSelect>
						</Field>

						<Field label="Assigned role">
							<SearchableSelect
								aria-label="Assignment role"
								value={scopedRoleId}
								onChange={(event) => setScopedRoleId(event.target.value)}
								required
							>
								{assignableScopedRoles.map((role) => (
									<option key={role.id} value={role.id}>
										{role.name}
									</option>
								))}
							</SearchableSelect>
						</Field>

						{(assignScopeMut.error || removeAssignmentMut.error) && (
							<p role="alert" className="text-xs text-destructive">
								{assignScopeMut.error?.message ??
									removeAssignmentMut.error?.message}
							</p>
						)}

						<div className="flex justify-end gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() => setAccessUserId(null)}
							>
								Close
							</Button>
							<Button type="submit" disabled={assignScopeMut.isPending || !targetId}>
								{assignScopeMut.isPending ? 'Assigning…' : 'Assign role'}
							</Button>
						</div>
					</form>
				</div>
			</Modal>

			<Modal
				open={roleModalOpen}
				onOpenChange={(open) => {
					if (!open) {
						setRoleModalOpen(false);
						setEditingRole(null);
					}
				}}
				title={editingRole ? `Edit role · ${editingRole.name}` : 'Create custom role'}
				description="Select the exact capabilities granted by this role globally or on an assigned project or website."
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						saveRoleMut.mutate();
					}}
				>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label="Role name">
							<Input
								required
								value={roleName}
								onChange={(event) => {
									const value = event.target.value;
									setRoleName(value);
									if (!roleSlugTouched && !editingRole) {
										setRoleSlug(slugifyRoleName(value));
									}
								}}
								placeholder="Content Editor"
							/>
						</Field>
						<Field label="Role identifier">
							<Input
								required
								disabled={Boolean(editingRole)}
								value={roleSlug}
								onChange={(event) => {
									setRoleSlugTouched(true);
									setRoleSlug(event.target.value);
								}}
								placeholder="content-editor"
							/>
						</Field>
					</div>
					<Field label="Description">
						<Input
							value={roleDescription}
							onChange={(event) => setRoleDescription(event.target.value)}
							placeholder="Can manage files and WordPress updates without deleting sites."
						/>
					</Field>

					<PermissionSelector
						selected={rolePermissions}
						onChange={setRolePermissions}
						allowUserManagement={Boolean(currentUser?.isAdmin)}
					/>

					{saveRoleMut.error && (
						<p role="alert" className="text-xs text-destructive">
							{saveRoleMut.error.message}
						</p>
					)}

					<div className="flex justify-end gap-2">
						<Button
							type="button"
							variant="outline"
							onClick={() => {
								setRoleModalOpen(false);
								setEditingRole(null);
							}}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={saveRoleMut.isPending}>
							{saveRoleMut.isPending
								? 'Saving…'
								: editingRole
									? 'Save role'
									: 'Create role'}
						</Button>
					</div>
				</form>
			</Modal>
		</>
	);
}
