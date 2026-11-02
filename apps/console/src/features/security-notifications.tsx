import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, DataTable, NavLink, PageHeader } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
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
	const { query, read } = useSecurityNotifications();
	return (
		<>
			<PageHeader
				title="Notifications"
				description="Grouped security integration warnings across managed servers."
			>
				<Button disabled={read.isPending} onClick={() => read.mutate(undefined)}>
					Mark all as read
				</Button>
			</PageHeader>
			{query.isError || read.isError ? <Card>Notifications are unavailable.</Card> : null}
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
								<p className="text-sm text-muted-foreground">{row.message}</p>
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
					{ key: 'time', label: 'Last observation', value: (row) => row.lastSeen },
				]}
				actions={(row) =>
					row.read ? [] : [{ label: 'Mark as read', onClick: () => read.mutate(row.id) }]
				}
			/>
			<p className="mt-4 text-sm text-muted-foreground">
				Warnings are grouped by server and component. Persistent warnings become unread
				again after 30 minutes. Read status is shared by administrators. Individual blocked
				requests do not create notifications.
			</p>
		</>
	);
}
