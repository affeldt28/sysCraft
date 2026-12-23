import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
	Badge,
	Card,
	DataTable,
	NavLink,
	PageHeader,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { getNotifications, markNotificationsRead } from '@/lib/notifications.functions';
import { unwrap } from '@/lib/providers';
import { getSecurityNotifications, markSecurityNotificationsRead } from '@/lib/security.functions';
import * as m from '@/paraglide/messages';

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
			<PageHeader title={m.sec_notif_title()} description={m.sec_notif_desc()}>
				<Button
					disabled={read.isPending || markSystemRead.isPending}
					onClick={() => {
						read.mutate(undefined);
						markSystemRead.mutate(undefined);
					}}
				>
					{m.sec_notif_mark_all()}
				</Button>
			</PageHeader>
			<div className="space-y-5">
				<Card title={m.sec_notif_alerts_title()}>
					<DataTable
						rows={systemQuery.data ?? []}
						empty={m.sec_notif_alerts_empty()}
						columns={[
							{
								key: 'category',
								label: m.sec_notif_col_category(),
								value: (row) => row.category,
							},
							{
								key: 'severity',
								label: m.sec_hardening_col_severity(),
								value: (row) => translateStatus(row.severity),
								render: (row) => <Badge status={row.severity} />,
							},
							{
								key: 'title',
								label: m.sec_notif_col_alert(),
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
								label: m.sec_notif_col_status(),
								value: (row) => (row.read ? m.status_read() : m.status_unread()),
							},
						]}
						actions={(row) =>
							row.read
								? []
								: [
										{
											label: m.sec_notif_mark_read(),
											onClick: () => markSystemRead.mutate(row.id),
										},
									]
						}
					/>
				</Card>

				<Card title={m.sec_notif_warnings_title()}>
					{query.isError || read.isError ? (
						<p className="mb-3 text-sm text-destructive">
							{m.sec_notif_warnings_unavailable()}
						</p>
					) : null}
					<DataTable
						rows={query.data ?? []}
						searchLabel={m.sec_notif_search()}
						columns={[
							{
								key: 'server',
								label: m.proxy_col_server(),
								value: (row) => row.server,
							},
							{
								key: 'severity',
								label: m.sec_hardening_col_severity(),
								value: (row) => translateStatus(row.severity),
							},
							{
								key: 'title',
								label: m.sec_notif_col_notification(),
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
								label: m.sec_notif_col_state(),
								value: (row) =>
									row.active
										? m.sec_notif_state_active()
										: m.sec_notif_state_resolved(),
							},
							{
								key: 'read',
								label: m.sec_notif_col_read_status(),
								value: (row) => (row.read ? m.status_read() : m.status_unread()),
							},
							{
								key: 'time',
								label: m.sec_notif_col_last_seen(),
								value: (row) => row.lastSeen,
							},
						]}
						actions={(row) =>
							row.read
								? []
								: [
										{
											label: m.sec_notif_mark_read(),
											onClick: () => read.mutate(row.id),
										},
									]
						}
					/>
				</Card>
			</div>
			<p className="mt-4 text-sm text-muted-foreground">{m.sec_notif_footer()}</p>
		</>
	);
}
