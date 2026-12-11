import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Card, DataTable, NavLink, PageHeader } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { getNotifications, markNotificationsRead } from '@/lib/notifications.functions';
import { unwrap } from '@/lib/providers';
import { getSecurityNotifications, markSecurityNotificationsRead } from '@/lib/security.functions';

export function useSecurityNotifications(enabled = true) {
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['security-notifications'],
		queryFn: async () => unwrap(await getSecurityNotifications()),
		enabled,
		refetchInterval: 30000,
	});
	const read = useMutation({
		mutationFn: async (id?: string) =>
			unwrap(await markSecurityNotificationsRead({ data: id })),
		onSuccess: () => client.invalidateQueries({ queryKey: ['security-notifications'] }),
	});
	return { query, read };
}
export function LiveSecurityNotifications() {
	const client = useQueryClient();
	const { query, read } = useSecurityNotifications();
	const systemQuery = useQuery({
		queryKey: ['system-notifications'],
		queryFn: async () => unwrap(await getNotifications()),
		refetchInterval: 30000,
	});
	const markSystemRead = useMutation({
		mutationFn: async (id?: string) => unwrap(await markNotificationsRead({ data: id })),
		onSuccess: () => client.invalidateQueries({ queryKey: ['system-notifications'] }),
	});
	return (
		<>
			<PageHeader
				title="Notifications"
				description="Grouped security integration warnings and operational alerts across managed websites."
			>
				<Button
					disabled={read.isPending || markSystemRead.isPending}
					onClick={() => {
						read.mutate(undefined);
						markSystemRead.mutate(undefined);
					}}
				>
					Mark all as read
				</Button>
			</PageHeader>
			<div className="space-y-5">
				<Card title="Maintenance & operational alerts">
					<DataTable
						rows={systemQuery.data ?? []}
						empty="No operational alerts recorded."
						columns={[
							{ key: 'category', label: 'Category', value: (row) => row.category },
							{
								key: 'severity',
								label: 'Severity',
								value: (row) => row.severity,
								render: (row) => <Badge status={row.severity} />,
							},
							{
								key: 'title',
								label: 'Alert',
								value: (row) => `${row.title} ${row.message}`,
								render: (row) => (
									<div>
										{row.resourceType === 'php' ? (
											<NavLink
												href="/php"
												className="font-medium text-accent-text hover:underline"
											>
												{row.title}
											</NavLink>
										) : (
											<p className="font-medium">{row.title}</p>
										)}
										<p className="text-xs text-muted-foreground">
											{row.message}
										</p>
									</div>
								),
							},
							{
								key: 'read',
								label: 'Status',
								value: (row) => (row.read ? 'Read' : 'Unread'),
							},
						]}
						actions={(row) =>
							row.read
								? []
								: [
										{
											label: 'Mark as read',
											onClick: () => markSystemRead.mutate(row.id),
										},
									]
						}
					/>
				</Card>

				<Card title="Security integration warnings">
					{query.isError || read.isError ? (
						<p className="mb-3 text-sm text-destructive">
							Notifications are unavailable.
						</p>
					) : null}
					<DataTable
						rows={query.data ?? []}
						searchLabel="Search notifications"
						columns={[
							{ key: 'server', label: 'Server', value: (row) => row.server },
							{ key: 'severity', label: 'Severity', value: (row) => row.severity },
							{
								key: 'title',
								label: 'Notification',
								value: (row) => row.title,
								render: (row) => (
									<NavLink href="/security/servers">
										{row.title}
										<p className="text-sm text-muted-foreground">
											{row.message}
										</p>
									</NavLink>
								),
							},
							{
								key: 'state',
								label: 'State',
								value: (row) => (row.active ? 'Active' : 'Resolved'),
							},
							{
								key: 'read',
								label: 'Read status',
								value: (row) => (row.read ? 'Read' : 'Unread'),
							},
							{
								key: 'time',
								label: 'Last observation',
								value: (row) => row.lastSeen,
							},
						]}
						actions={(row) =>
							row.read
								? []
								: [{ label: 'Mark as read', onClick: () => read.mutate(row.id) }]
						}
					/>
				</Card>
			</div>
			<p className="mt-4 text-sm text-muted-foreground">
				Warnings are grouped by server and component. Persistent warnings become unread
				again after 30 minutes. Read status is shared by administrators. Individual blocked
				requests do not create notifications.
			</p>
		</>
	);
}
