import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Badge, Card, useFeedback } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { ShieldCheck, User, X } from '@/components/ui/icons';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useRuntime } from '@/lib/live-context';
import { unwrap } from '@/lib/providers';
import {
	deleteRoleAssignment,
	getRoles,
	getScopedAccess,
	getUsers,
	upsertRoleAssignment,
} from '@/lib/users.functions';
import { m } from '@/paraglide/messages';

export function ScopedAccessCard({
	scopeType,
	targetId,
}: {
	scopeType: 'project' | 'website';
	targetId: string;
}) {
	const { user } = useRuntime();
	const canManageUsers = Boolean(user?.isAdmin || user?.permissions?.includes('users.manage'));
	if (!canManageUsers) return null;
	return <ScopedAccessCardContent scopeType={scopeType} targetId={targetId} />;
}

function ScopedAccessCardContent({
	scopeType,
	targetId,
}: {
	scopeType: 'project' | 'website';
	targetId: string;
}) {
	const cache = useQueryClient();
	const { notify, confirm } = useFeedback();

	const accessQuery = useQuery({
		queryKey: ['scoped-access', scopeType, targetId],
		enabled: Boolean(targetId),
		queryFn: async () => unwrap(await getScopedAccess({ data: { scopeType, targetId } })),
	});
	const usersQuery = useQuery({
		queryKey: ['rbac-users'],
		queryFn: async () => unwrap(await getUsers()),
	});
	const rolesQuery = useQuery({
		queryKey: ['rbac-roles'],
		queryFn: async () => unwrap(await getRoles()),
	});

	const assignableUsers = (usersQuery.data ?? []).filter(
		(u) => !u.disabled && u.role !== 'admin',
	);
	const assignableRoles = (rolesQuery.data ?? []).filter((r) => r.slug !== 'admin');

	const [selectedUserId, setSelectedUserId] = useState('');
	const [selectedRoleId, setSelectedRoleId] = useState('webmaster');

	useEffect(() => {
		if (!selectedUserId && assignableUsers.length > 0) {
			setSelectedUserId(assignableUsers[0]!.id);
		}
	}, [assignableUsers, selectedUserId]);

	useEffect(() => {
		if (
			assignableRoles.length > 0 &&
			!assignableRoles.some((r) => r.id === selectedRoleId || r.slug === selectedRoleId)
		) {
			setSelectedRoleId(assignableRoles[0]!.id);
		}
	}, [assignableRoles, selectedRoleId]);

	const assignMut = useMutation({
		mutationFn: async () => {
			if (!selectedUserId || !selectedRoleId) {
				throw new Error(m.access_error_choose_both());
			}
			const payload =
				scopeType === 'project'
					? {
							userId: selectedUserId,
							roleId: selectedRoleId,
							scopeType: 'project' as const,
							projectId: targetId,
						}
					: {
							userId: selectedUserId,
							roleId: selectedRoleId,
							scopeType: 'website' as const,
							websiteId: targetId,
						};
			return unwrap(await upsertRoleAssignment({ data: payload }));
		},
		onSuccess: async () => {
			await Promise.all([
				cache.invalidateQueries({ queryKey: ['scoped-access', scopeType, targetId] }),
				cache.invalidateQueries({ queryKey: ['rbac-users'] }),
			]);
			notify(m.access_saved());
		},
	});

	const removeMut = useMutation({
		mutationFn: async (assignmentId: string) =>
			unwrap(await deleteRoleAssignment({ data: { id: assignmentId } })),
		onSuccess: async () => {
			await Promise.all([
				cache.invalidateQueries({ queryKey: ['scoped-access', scopeType, targetId] }),
				cache.invalidateQueries({ queryKey: ['rbac-users'] }),
			]);
			notify(m.access_removed());
		},
	});

	const direct = accessQuery.data?.direct ?? [];
	const inherited = accessQuery.data?.inherited ?? [];
	const scopeLabel =
		scopeType === 'project' ? m.access_scope_project() : m.access_scope_website();

	return (
		<Card
			title={m.access_card_title()}
			description={
				scopeType === 'project'
					? m.access_card_desc_project()
					: m.access_card_desc_website()
			}
		>
			{accessQuery.error && (
				<p role="alert" className="mb-3 text-xs text-destructive">
					{accessQuery.error.message}
				</p>
			)}
			{(assignMut.error || removeMut.error) && (
				<p role="alert" className="mb-3 text-xs text-destructive">
					{assignMut.error?.message ?? removeMut.error?.message}
				</p>
			)}

			<div className="space-y-4">
				{direct.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{scopeType === 'project'
							? m.access_empty_project()
							: m.access_empty_website()}
					</p>
				) : (
					<div className="divide-y rounded-md border">
						{direct.map((entry) => (
							<div
								key={entry.id}
								className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
							>
								<div className="flex min-w-0 items-center gap-2.5">
									<User size={15} className="shrink-0 text-muted-foreground" />
									<div className="min-w-0">
										<p className="truncate font-medium">{entry.userName}</p>
										<p className="truncate text-xs text-muted-foreground">
											{entry.userEmail}
										</p>
									</div>
								</div>
								<div className="flex items-center gap-2">
									<Badge status={entry.roleName} />
									<Button
										type="button"
										variant="outline"
										disabled={removeMut.isPending}
										onClick={() =>
											confirm({
												title: m.access_confirm_title(),
												message: m.access_confirm_message({
													user: entry.userName,
													role: entry.roleName,
													scope: scopeLabel,
												}),
												label: m.common_remove(),
												action: async () => {
													await removeMut.mutateAsync(entry.id);
												},
											})
										}
									>
										<X size={14} aria-hidden="true" />
										{m.common_remove()}
									</Button>
								</div>
							</div>
						))}
					</div>
				)}

				{scopeType === 'website' && inherited.length > 0 && (
					<div className="space-y-2">
						<p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
							<ShieldCheck size={14} aria-hidden="true" />
							{m.access_inherited_from_project()}
						</p>
						<div className="divide-y rounded-md border bg-muted/20">
							{inherited.map((entry) => (
								<div
									key={entry.id}
									className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2 text-xs"
								>
									<div>
										<span className="font-medium text-foreground">
											{entry.userName}
										</span>{' '}
										<span className="text-muted-foreground">
											({entry.userEmail})
										</span>
									</div>
									<Badge
										status={m.access_inherited_badge({ role: entry.roleName })}
									/>
								</div>
							))}
						</div>
					</div>
				)}

				<div className="border-t pt-4">
					{assignableUsers.length === 0 ? (
						<p className="text-xs text-muted-foreground">{m.access_no_users()}</p>
					) : (
						<form
							className="flex flex-wrap items-end gap-3"
							onSubmit={(event) => {
								event.preventDefault();
								assignMut.mutate();
							}}
						>
							<label className="min-w-50 flex-1 space-y-1 text-xs">
								<span className="font-medium text-muted-foreground">
									{m.access_user_label()}
								</span>
								<SearchableSelect
									aria-label={m.access_user_aria()}
									value={selectedUserId}
									onChange={(event) => setSelectedUserId(event.target.value)}
									required
								>
									{assignableUsers.map((u) => (
										<option key={u.id} value={u.id}>
											{u.name} ({u.email})
										</option>
									))}
								</SearchableSelect>
							</label>
							<label className="min-w-45 flex-1 space-y-1 text-xs">
								<span className="font-medium text-muted-foreground">
									{scopeType === 'project'
										? m.access_project_role_label()
										: m.access_website_role_label()}
								</span>
								<SearchableSelect
									aria-label={m.access_role_aria()}
									value={selectedRoleId}
									onChange={(event) => setSelectedRoleId(event.target.value)}
									required
								>
									{assignableRoles.map((role) => (
										<option key={role.id} value={role.id}>
											{role.name}
										</option>
									))}
								</SearchableSelect>
							</label>
							<Button type="submit" disabled={assignMut.isPending || !selectedUserId}>
								{assignMut.isPending ? m.common_saving() : m.access_assign_role()}
							</Button>
						</form>
					)}
				</div>
			</div>
		</Card>
	);
}
