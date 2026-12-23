import {
	PERMISSION_CATALOG,
	type Permission,
	type PermissionGroup,
	type PublicRole,
	type PublicUserSummary,
} from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	FormField,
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
import * as m from '@/paraglide/messages';

const PERMISSION_GROUPS: PermissionGroup[] = [
	'Websites',
	'Projects',
	'Databases & Backups',
	'Infrastructure & Security',
	'Administration',
];

function permissionGroupLabel(group: PermissionGroup): string {
	switch (group) {
		case 'Websites':
			return m.users_perm_group_websites();
		case 'Projects':
			return m.users_perm_group_projects();
		case 'Databases & Backups':
			return m.users_perm_group_databases_backups();
		case 'Infrastructure & Security':
			return m.users_perm_group_infra_security();
		case 'Administration':
			return m.users_perm_group_admin();
	}
}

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
		<div className="max-h-85 space-y-4 overflow-y-auto pr-1">
			{PERMISSION_GROUPS.map((group) => {
				const entries = PERMISSION_CATALOG.filter((item) => item.group === group);
				return (
					<div key={group} className="rounded-md border p-3">
						<div className="mb-2 flex items-center justify-between">
							<p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
								{permissionGroupLabel(group)}
							</p>
							<Button
								type="button"
								variant="ghost"
								className="h-auto px-2 py-0.5 text-xs"
								onClick={() => toggleGroup(group)}
							>
								{m.users_toggle_group()}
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
			notify(m.users_toast_created());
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
			notify(m.users_toast_updated());
		},
	});

	const resetPasswordMut = useMutation({
		mutationFn: async () => {
			if (!resetTarget) throw new Error(m.users_select_user_error());
			return unwrap(
				await resetUserPassword({ data: { id: resetTarget.id, password: resetPassword } }),
			);
		},
		onSuccess: async () => {
			await refreshRbac();
			setResetTarget(null);
			setResetPassword('');
			notify(m.users_toast_password_reset());
		},
	});

	const deleteUserMut = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteUser({ data: { id } })),
		onSuccess: async () => {
			await refreshRbac();
			notify(m.users_toast_deleted());
		},
	});

	const assignScopeMut = useMutation({
		mutationFn: async () => {
			if (!accessUserId || !targetId) {
				throw new Error(m.users_select_target_error());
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
			notify(m.users_toast_assignment_saved());
		},
	});

	const removeAssignmentMut = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteRoleAssignment({ data: { id } })),
		onSuccess: async () => {
			await refreshRbac();
			notify(m.users_toast_assignment_removed());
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
			notify(editingRole ? m.users_toast_role_updated() : m.users_toast_role_created());
		},
	});

	const deleteRoleMut = useMutation({
		mutationFn: async (id: string) => unwrap(await deleteRole({ data: { id } })),
		onSuccess: async () => {
			await refreshRbac();
			notify(m.users_toast_role_deleted());
		},
	});

	const tabs = visibleSettingsTabs(currentUser);
	const effectiveTabs = tabs.some((item) => item.href === '/settings/users')
		? tabs
		: [...tabs, { label: m.users_title(), href: '/settings/users' }];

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
				<PageHeader title={m.users_title()} description={m.users_desc_denied()} />
				<Tabs items={tabs} active="/settings/users" />
				<Card title={m.users_perm_required_title()}>
					<p className="text-sm text-muted-foreground">
						{m.users_perm_required_prefix()}
						<code>users.manage</code>
						{m.users_perm_required_suffix()}
					</p>
				</Card>
			</>
		);
	}

	return (
		<>
			<PageHeader title={m.users_title()} description={m.users_desc()}>
				{section === 'users' ? (
					<Button
						type="button"
						onClick={() => {
							setNewPassword(generateSecurePassword());
							setCreateOpen(true);
						}}
					>
						<Plus size={14} aria-hidden="true" />
						{m.users_create_user()}
					</Button>
				) : (
					<Button type="button" onClick={openCreateRole}>
						<Plus size={14} aria-hidden="true" />
						{m.users_create_role()}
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
					{m.users_tab_users({ count: String(usersQuery.data?.length ?? 0) })}
				</Button>
				<Button
					type="button"
					variant={section === 'roles' ? 'default' : 'outline'}
					onClick={() => setSection('roles')}
				>
					<ShieldCheck size={14} aria-hidden="true" />
					{m.users_tab_roles({ count: String(allRoles.length) })}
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
					searchLabel={m.users_search()}
					empty={m.users_empty()}
					columns={[
						{
							key: 'name',
							label: m.users_col_user(),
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
							label: m.users_col_global_role(),
							value: (row) => row.roleName,
							render: (row) => <Badge status={row.roleName} />,
						},
						{
							key: 'assignments',
							label: m.users_col_access(),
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
										{m.users_access_all()}
									</span>
								) : row.assignments.length === 0 ? (
									<span className="text-xs text-muted-foreground">
										{m.users_access_global_only()}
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
													? m.users_access_project({
															name:
																a.projectName ?? a.projectId ?? '',
														})
													: m.users_access_site({
															name:
																a.websiteName ??
																a.websiteDomain ??
																a.websiteId ??
																'',
														})}
											</span>
										))}
									</div>
								),
						},
						{
							key: 'status',
							label: m.users_col_status(),
							value: (row) =>
								row.disabled ? m.status_disabled() : m.status_enabled(),
							render: (row) => (
								<Badge status={row.disabled ? 'Disabled' : 'Active'} />
							),
						},
					]}
					actions={(row) => [
						...(row.role !== 'admin'
							? [
									{
										label: m.users_action_manage_access(),
										onClick: () => openAccessModal(row),
									},
								]
							: []),
						{
							label: m.users_action_edit(),
							onClick: () => {
								setEditingUser(row);
								setEditName(row.name);
								setEditEmail(row.email);
								setEditRole(row.role);
							},
						},
						{
							label: m.users_action_reset_password(),
							onClick: () => {
								setResetTarget(row);
								setResetPassword(generateSecurePassword());
							},
						},
						{
							label: row.disabled
								? m.users_action_enable()
								: m.users_action_disable(),
							disabled: row.id === currentUser?.id,
							onClick: () =>
								updateUserMut.mutate({ id: row.id, disabled: !row.disabled }),
						},
						{
							label: m.users_action_delete(),
							danger: true,
							disabled: row.id === currentUser?.id,
							onClick: () =>
								confirm({
									title: m.users_delete_confirm_title({ name: row.name }),
									message: m.users_delete_confirm_msg(),
									label: m.users_action_delete(),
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
					searchLabel={m.users_roles_search()}
					empty={m.users_roles_empty()}
					columns={[
						{
							key: 'name',
							label: m.users_roles_col_role(),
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
							label: m.users_roles_col_type(),
							value: (row) =>
								row.isSystem
									? m.users_roles_type_builtin()
									: m.users_roles_type_custom(),
							render: (row) => (
								<Badge
									status={row.isSystem ? 'System' : 'Custom'}
									tone={row.isSystem ? 'info' : 'neutral'}
								/>
							),
						},
						{
							key: 'permissions',
							label: m.users_roles_col_permissions(),
							value: (row) => row.permissions.join(', '),
							render: (row) => (
								<div className="max-w-md space-y-1">
									<p className="text-xs text-muted-foreground">
										{row.description || m.users_roles_no_desc()}
									</p>
									<p className="font-mono text-xs">
										{row.slug === 'admin'
											? m.users_roles_all_perms()
											: row.permissions.length === 0
												? m.users_roles_scoped_only()
												: m.users_roles_perm_count({
														count: String(row.permissions.length),
														list: `${row.permissions.slice(0, 4).join(', ')}${row.permissions.length > 4 ? ` +${row.permissions.length - 4}` : ''}`,
													})}
									</p>
								</div>
							),
						},
						{
							key: 'usage',
							label: m.users_roles_col_usage(),
							value: (row) =>
								m.users_roles_usage_search({
									users: String(row.userCount),
									scoped: String(row.assignmentCount),
								}),
							render: (row) => (
								<span className="text-xs text-muted-foreground">
									{m.users_roles_usage_summary({
										users: String(row.userCount),
										scoped: String(row.assignmentCount),
									})}
								</span>
							),
						},
					]}
					actions={(row) => [
						{
							label: m.users_roles_action_edit(),
							disabled: row.slug === 'admin',
							onClick: () => openEditRole(row),
						},
						...(!row.isSystem
							? [
									{
										label: m.users_roles_action_delete(),
										danger: true,
										disabled: row.userCount > 0 || row.assignmentCount > 0,
										onClick: () =>
											confirm({
												title: m.users_roles_delete_title({
													name: row.name,
												}),
												message: m.users_roles_delete_msg(),
												label: m.users_roles_action_delete(),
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
				title={m.users_create_user()}
				description={m.users_modal_create_desc()}
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						createUserMut.mutate();
					}}
				>
					<FormField label={m.users_field_name()}>
						<Input
							required
							value={newName}
							onChange={(event) => setNewName(event.target.value)}
							placeholder={m.users_placeholder_name()}
						/>
					</FormField>
					<FormField label={m.users_field_email()}>
						<Input
							required
							type="email"
							value={newEmail}
							onChange={(event) => setNewEmail(event.target.value)}
							placeholder={m.users_placeholder_email()}
						/>
					</FormField>
					<FormField label={m.users_field_password()} hint={m.users_hint_password()}>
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
								{m.users_generate()}
							</Button>
						</div>
					</FormField>
					<FormField label={m.users_col_global_role()} hint={m.users_hint_global_role()}>
						<SearchableSelect
							aria-label={m.users_col_global_role()}
							value={newGlobalRole}
							onChange={(event) => setNewGlobalRole(event.target.value)}
						>
							{assignableGlobalRoles.map((r) => (
								<option key={r.id} value={r.slug}>
									{r.name}
								</option>
							))}
						</SearchableSelect>
					</FormField>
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
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={createUserMut.isPending}>
							{createUserMut.isPending ? m.users_creating() : m.users_create_user()}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(editingUser)}
				onOpenChange={(open) => {
					if (!open) setEditingUser(null);
				}}
				title={m.users_modal_edit_title({
					name: editingUser?.name ?? m.users_fallback_user(),
				})}
				description={m.users_modal_edit_desc()}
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
					<FormField label={m.users_field_name()}>
						<Input
							required
							value={editName}
							onChange={(event) => setEditName(event.target.value)}
						/>
					</FormField>
					<FormField label={m.users_field_email()}>
						<Input
							required
							type="email"
							value={editEmail}
							onChange={(event) => setEditEmail(event.target.value)}
						/>
					</FormField>
					<FormField label={m.users_col_global_role()}>
						<SearchableSelect
							aria-label={m.users_edit_role_aria()}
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
					</FormField>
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
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={updateUserMut.isPending}>
							{updateUserMut.isPending ? m.common_saving() : m.common_save_changes()}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(resetTarget)}
				onOpenChange={(open) => {
					if (!open) setResetTarget(null);
				}}
				title={m.users_modal_reset_title({
					name: resetTarget?.name ?? m.users_fallback_user(),
				})}
				description={m.users_modal_reset_desc()}
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						resetPasswordMut.mutate();
					}}
				>
					<FormField label={m.users_field_new_password()} hint={m.users_hint_password()}>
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
								{m.users_generate()}
							</Button>
						</div>
					</FormField>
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
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={resetPasswordMut.isPending}>
							{resetPasswordMut.isPending
								? m.users_updating()
								: m.users_action_reset_password()}
						</Button>
					</div>
				</form>
			</Modal>

			<Modal
				open={Boolean(accessUser)}
				onOpenChange={(open) => {
					if (!open) setAccessUserId(null);
				}}
				title={m.users_modal_access_title({ name: accessUser?.name ?? '' })}
				description={m.users_modal_access_desc()}
			>
				<div className="space-y-5">
					<div className="space-y-2">
						<p className="text-xs font-medium text-muted-foreground">
							{m.users_access_current()}
						</p>
						{!accessUser || accessUser.assignments.length === 0 ? (
							<p className="rounded-md border p-3 text-xs text-muted-foreground">
								{m.users_access_empty({ role: accessUser?.roleName ?? '' })}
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
													? m.users_access_project({
															name:
																assignment.projectName ??
																assignment.projectId ??
																'',
														})
													: m.users_access_website({
															name:
																assignment.websiteName ??
																assignment.websiteDomain ??
																assignment.websiteId ??
																'',
														})}
											</p>
											<p className="text-muted-foreground">
												{m.users_access_role_label({
													role: assignment.roleName,
												})}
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
											{m.common_remove()}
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
								{m.users_scope_project()}
							</Button>
							<Button
								type="button"
								variant={scopeType === 'website' ? 'default' : 'outline'}
								onClick={() => {
									setScopeType('website');
									setTargetId(websiteTargets[0]?.id ?? '');
								}}
							>
								{m.users_scope_website()}
							</Button>
						</div>

						<FormField
							label={
								scopeType === 'project'
									? m.users_field_project()
									: m.users_field_website()
							}
						>
							<SearchableSelect
								aria-label={m.users_assignment_target_aria()}
								value={targetId}
								onChange={(event) => setTargetId(event.target.value)}
								required
							>
								<option value="">
									{scopeType === 'project'
										? m.users_select_project()
										: m.users_select_website()}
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
						</FormField>

						<FormField label={m.users_field_assigned_role()}>
							<SearchableSelect
								aria-label={m.users_assignment_role_aria()}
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
						</FormField>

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
								{m.common_close()}
							</Button>
							<Button type="submit" disabled={assignScopeMut.isPending || !targetId}>
								{assignScopeMut.isPending
									? m.users_assigning()
									: m.users_assign_role()}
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
				title={
					editingRole
						? m.users_modal_role_edit_title({ name: editingRole.name })
						: m.users_modal_role_create_title()
				}
				description={m.users_modal_role_desc()}
			>
				<form
					className="space-y-4"
					onSubmit={(event) => {
						event.preventDefault();
						saveRoleMut.mutate();
					}}
				>
					<div className="grid gap-3 sm:grid-cols-2">
						<FormField label={m.users_field_role_name()}>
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
								placeholder={m.users_placeholder_role_name()}
							/>
						</FormField>
						<FormField label={m.users_field_role_slug()}>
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
						</FormField>
					</div>
					<FormField label={m.users_field_role_desc()}>
						<Input
							value={roleDescription}
							onChange={(event) => setRoleDescription(event.target.value)}
							placeholder={m.users_placeholder_role_desc()}
						/>
					</FormField>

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
							{m.common_cancel()}
						</Button>
						<Button type="submit" disabled={saveRoleMut.isPending}>
							{saveRoleMut.isPending
								? m.common_saving()
								: editingRole
									? m.users_save_role()
									: m.users_create_role()}
						</Button>
					</div>
				</form>
			</Modal>
		</>
	);
}
