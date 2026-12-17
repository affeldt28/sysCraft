import type { MaintenanceUpdateMode } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
	Badge,
	Card,
	DataTable,
	ErrorState,
	FormField,
	NavLink,
	PageHeader,
	Tabs,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { WebsiteTabs } from '@/components/website-tabs';
import { formatDateTime } from '@/lib/format';
import {
	getMaintenanceOverview,
	getWebsiteMaintenance,
	triggerMaintenanceRun,
	upsertMaintenancePolicy,
} from '@/lib/maintenance.functions';
import { unwrap } from '@/lib/providers';
import { m } from '@/paraglide/messages';

function MaintenanceTabs({ tab }: { tab: 'overview' | 'schedules' | 'history' }) {
	return (
		<Tabs
			active={tab === 'overview' ? '/maintenance' : `/maintenance/${tab}`}
			items={[
				{ label: m.nav_overview(), href: '/maintenance' },
				{ label: m.nav_schedules(), href: '/maintenance/schedules' },
				{ label: m.nav_history(), href: '/maintenance/history' },
			]}
		/>
	);
}

export function MaintenanceConsole({ tab }: { tab: 'overview' | 'schedules' | 'history' }) {
	const query = useQuery({
		queryKey: ['maintenance', 'overview'],
		queryFn: async () => unwrap(await getMaintenanceOverview()),
		refetchInterval: 15000,
	});
	const data = query.data;

	return (
		<>
			<PageHeader title={m.maintenance_title()} description={m.maintenance_desc()} />
			<MaintenanceTabs tab={tab} />

			{query.error && (
				<p
					className="mb-4 rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive"
					role="alert"
				>
					{query.error.message}
				</p>
			)}

			{tab === 'overview' && (
				<div className="space-y-5">
					<div className="grid gap-4 md:grid-cols-3">
						<Card title={m.maintenance_card_policies()}>
							<p className="text-2xl font-semibold">
								{(data?.schedules ?? []).filter((s) => s.enabled).length}
							</p>
							<p className="text-xs text-muted-foreground">
								{m.maintenance_card_policies_detail({
									count: data?.schedules.length ?? 0,
								})}
							</p>
						</Card>
						<Card title={m.maintenance_card_pending()}>
							<p className="text-2xl font-semibold">
								{data?.pendingSites.length ?? 0}
							</p>
							<p className="text-xs text-muted-foreground">
								{m.maintenance_card_pending_detail()}
							</p>
						</Card>
						<Card title={m.maintenance_card_failed()}>
							<p className="text-2xl font-semibold">{data?.failedRuns.length ?? 0}</p>
							<p className="text-xs text-muted-foreground">
								{m.maintenance_card_failed_detail()}
							</p>
						</Card>
					</div>

					<Card title={m.maintenance_pending_title()}>
						<DataTable
							rows={(data?.pendingSites ?? []).map((site) => ({
								...site,
								id: site.websiteId,
							}))}
							empty={m.maintenance_pending_empty()}
							columns={[
								{
									key: 'website',
									label: m.maintenance_col_website(),
									value: (row) => row.websiteName,
									render: (row) => (
										<NavLink href={`/websites/${row.websiteId}/maintenance`}>
											{row.websiteName} ({row.primaryDomain})
										</NavLink>
									),
								},
								{
									key: 'server',
									label: m.github_server_label(),
									value: (row) => row.serverName,
								},
								{
									key: 'updates',
									label: m.maintenance_col_available(),
									value: (row) =>
										m.maintenance_available_summary({
											core: row.coreUpdates.length,
											plugins: row.plugins.length,
											themes: row.themes.length,
										}),
								},
							]}
						/>
					</Card>
				</div>
			)}

			{tab === 'schedules' && (
				<Card title={m.maintenance_schedules_title()}>
					<DataTable
						rows={data?.schedules ?? []}
						empty={m.maintenance_schedules_empty()}
						columns={[
							{
								key: 'website',
								label: m.maintenance_col_website(),
								value: (row) => row.websiteName,
								render: (row) => (
									<NavLink href={`/websites/${row.websiteId}/maintenance`}>
										{row.websiteName} ({row.primaryDomain})
									</NavLink>
								),
							},
							{
								key: 'enabled',
								label: m.maintenance_col_state(),
								value: (row) =>
									row.enabled ? m.status_enabled() : m.status_disabled(),
								render: (row) => (
									<Badge status={row.enabled ? 'Enabled' : 'Disabled'} />
								),
							},
							{
								key: 'schedule',
								label: m.maintenance_col_schedule(),
								value: (row) => `${row.scheduleCron} (${row.timezone})`,
							},
							{
								key: 'policies',
								label: m.maintenance_col_policies(),
								value: (row) =>
									m.maintenance_policies_summary({
										core: row.coreMode,
										plugins: row.pluginMode,
										themes: row.themeMode,
										container: row.containerAutoUpdate
											? m.maintenance_container_auto()
											: m.maintenance_container_manual(),
									}),
							},
							{
								key: 'nextRun',
								label: m.maintenance_col_next_run(),
								value: (row) =>
									row.nextRunAt
										? formatDateTime(row.nextRunAt)
										: m.status_disabled(),
							},
						]}
					/>
				</Card>
			)}

			{tab === 'history' && (
				<Card title={m.maintenance_history_title()}>
					<DataTable
						rows={data?.runs ?? []}
						empty={m.maintenance_history_empty()}
						columns={[
							{
								key: 'website',
								label: m.maintenance_col_website(),
								value: (row) => row.websiteName ?? row.websiteId,
								render: (row) => (
									<NavLink href={`/websites/${row.websiteId}/maintenance`}>
										{row.websiteName ?? row.websiteId}
									</NavLink>
								),
							},
							{
								key: 'trigger',
								label: m.maintenance_col_trigger(),
								value: (row) => row.trigger,
							},
							{
								key: 'status',
								label: 'Status',
								value: (row) => translateStatus(row.status),
								render: (row) => <Badge status={row.status} />,
							},
							{
								key: 'summary',
								label: m.live_col_result(),
								value: (row) => row.errorMessage ?? row.summary ?? '—',
							},
							{
								key: 'started',
								label: m.maintenance_col_started(),
								value: (row) => formatDateTime(row.startedAt),
							},
						]}
					/>
				</Card>
			)}
		</>
	);
}

export function WebsiteMaintenanceTab({ id }: { id: string }) {
	const cache = useQueryClient();
	const query = useQuery({
		queryKey: ['website-maintenance', id],
		queryFn: async () => unwrap(await getWebsiteMaintenance({ data: id })),
		refetchInterval: 10000,
	});

	const [enabled, setEnabled] = useState(false);
	const [scheduleCron, setScheduleCron] = useState('0 3 * * 0');
	const [timezone, setTimezone] = useState('UTC');
	const [containerAutoUpdate, setContainerAutoUpdate] = useState(false);
	const [coreMode, setCoreMode] = useState<MaintenanceUpdateMode>('notify');
	const [pluginMode, setPluginMode] = useState<MaintenanceUpdateMode>('notify');
	const [themeMode, setThemeMode] = useState<MaintenanceUpdateMode>('manual');
	const [requireBackup, setRequireBackup] = useState(true);
	const [backupMaxAgeHours, setBackupMaxAgeHours] = useState('24');

	useEffect(() => {
		const p = query.data?.policy;
		if (!p) return;
		setEnabled(p.enabled);
		setScheduleCron(p.scheduleCron);
		setTimezone(p.timezone);
		setCoreMode(p.coreMode);
		setContainerAutoUpdate(Boolean(p.containerAutoUpdate));
		setPluginMode(p.pluginMode);
		setThemeMode(p.themeMode);
		setRequireBackup(p.requireBackup);
		setBackupMaxAgeHours(String(p.backupMaxAgeHours));
	}, [query.data?.policy]);

	const savePolicy = useMutation({
		mutationFn: async () =>
			unwrap(
				await upsertMaintenancePolicy({
					data: {
						websiteId: id,
						enabled,
						scheduleCron: scheduleCron.trim(),
						timezone: timezone.trim() || 'UTC',
						coreMode,
						containerAutoUpdate,
						pluginMode,
						themeMode,
						requireBackup,
						backupMaxAgeHours: Number(backupMaxAgeHours) || 24,
					},
				}),
			),
		onSuccess: () =>
			Promise.all([
				cache.invalidateQueries({ queryKey: ['website-maintenance', id] }),
				cache.invalidateQueries({ queryKey: ['maintenance', 'overview'] }),
			]),
	});

	const triggerRun = useMutation({
		mutationFn: async (checkOnly: boolean) =>
			unwrap(
				await triggerMaintenanceRun({
					data: {
						idempotencyKey: crypto.randomUUID(),
						websiteId: id,
						scopes: ['core', 'plugins', 'themes'],
						checkOnly,
					},
				}),
			),
		onSuccess: () =>
			Promise.all([
				cache.invalidateQueries({ queryKey: ['website-maintenance', id] }),
				cache.invalidateQueries({ queryKey: ['maintenance', 'overview'] }),
			]),
	});

	const data = query.data;
	const pending = data?.pendingUpdates;

	return (
		<>
			<PageHeader
				title={
					data?.website
						? m.maintenance_tab_title_named({ name: data.website.name })
						: m.nav_maintenance()
				}
				description={
					data?.website
						? m.maintenance_tab_desc({ domain: data.website.primaryDomain })
						: undefined
				}
			>
				<div className="flex gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={triggerRun.isPending}
						onClick={() => triggerRun.mutate(true)}
					>
						{m.maintenance_check_updates()}
					</Button>
					<Button
						type="button"
						disabled={triggerRun.isPending}
						onClick={() => triggerRun.mutate(false)}
					>
						{m.maintenance_run()}
					</Button>
				</div>
			</PageHeader>
			<WebsiteTabs
				id={id}
				siteType={query.data?.website.type ?? 'wordpress'}
				active="maintenance"
			/>

			{(query.error || savePolicy.error || triggerRun.error) && (
				<ErrorState
					error={query.error ?? savePolicy.error ?? triggerRun.error}
					className="mb-4"
				/>
			)}

			<div className="mb-5 grid gap-5 lg:grid-cols-2">
				<Card title={m.maintenance_policy_title()}>
					<form
						className="space-y-3"
						onSubmit={(e) => {
							e.preventDefault();
							savePolicy.mutate();
						}}
					>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={enabled}
								onChange={(e) => setEnabled(e.target.checked)}
							/>
							{m.maintenance_enable_window()}
						</label>
						<div className="grid gap-3 sm:grid-cols-2">
							<FormField label={m.maintenance_cron()}>
								<Input
									required
									value={scheduleCron}
									onChange={(e) => setScheduleCron(e.target.value)}
									placeholder="0 3 * * 0"
								/>
							</FormField>
							<FormField label={m.maintenance_timezone()}>
								<Input
									required
									value={timezone}
									onChange={(e) => setTimezone(e.target.value)}
									placeholder="UTC"
								/>
							</FormField>
						</div>
						<div className="grid gap-3 sm:grid-cols-3">
							{(
								[
									[m.maintenance_scope_core(), coreMode, setCoreMode],
									[m.maintenance_scope_plugins(), pluginMode, setPluginMode],
									[m.maintenance_scope_themes(), themeMode, setThemeMode],
								] as const
							).map(([label, val, setter]) => (
								<FormField key={label} label={label}>
									<SearchableSelect
										value={val}
										onChange={(e) =>
											setter(e.target.value as MaintenanceUpdateMode)
										}
									>
										<option value="manual">
											{m.maintenance_mode_manual()}
										</option>
										<option value="notify">
											{m.maintenance_mode_notify()}
										</option>
										<option value="auto">{m.maintenance_mode_auto()}</option>
									</SearchableSelect>
								</FormField>
							))}
						</div>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={containerAutoUpdate}
								onChange={(event) => setContainerAutoUpdate(event.target.checked)}
							/>
							{m.maintenance_container_auto_label()}
						</label>
						<p className="text-sm text-muted-foreground">
							{m.maintenance_container_auto_note()}
						</p>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={requireBackup}
								onChange={(e) => setRequireBackup(e.target.checked)}
							/>
							{m.maintenance_require_backup()}
						</label>
						{requireBackup && (
							<FormField label={m.maintenance_backup_max_age()}>
								<Input
									type="number"
									min={1}
									max={168}
									value={backupMaxAgeHours}
									onChange={(e) => setBackupMaxAgeHours(e.target.value)}
								/>
							</FormField>
						)}
						<Button type="submit" disabled={savePolicy.isPending}>
							{savePolicy.isPending ? m.common_saving() : m.maintenance_save_policy()}
						</Button>
					</form>
				</Card>

				<Card title={m.maintenance_observed_title()}>
					<dl className="space-y-2 text-sm">
						<div>
							<dt className="text-xs text-muted-foreground">
								{m.maintenance_core_updates()}
							</dt>
							<dd>
								{pending?.coreUpdates.length
									? pending.coreUpdates.join(', ')
									: m.maintenance_up_to_date()}
							</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">
								{m.maintenance_plugins_updates()}
							</dt>
							<dd>
								{pending?.plugins.length
									? pending.plugins.join(', ')
									: m.status_none()}
							</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">
								{m.maintenance_themes_updates()}
							</dt>
							<dd>
								{pending?.themes.length
									? pending.themes.join(', ')
									: m.status_none()}
							</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">
								{m.maintenance_next_scheduled()}
							</dt>
							<dd>
								{data?.policy?.nextRunAt
									? formatDateTime(data.policy.nextRunAt)
									: m.status_disabled()}
							</dd>
						</div>
					</dl>
				</Card>
			</div>

			<Card title={m.maintenance_recent_runs()}>
				<DataTable
					rows={data?.runs ?? []}
					empty={m.maintenance_recent_runs_empty()}
					columns={[
						{
							key: 'trigger',
							label: m.maintenance_col_trigger(),
							value: (r) => r.trigger,
						},
						{
							key: 'status',
							label: 'Status',
							value: (r) => translateStatus(r.status),
							render: (r) => <Badge status={r.status} />,
						},
						{
							key: 'detail',
							label: m.maintenance_col_details(),
							value: (r) => r.errorMessage ?? r.summary ?? '—',
						},
						{
							key: 'started',
							label: m.maintenance_col_started(),
							value: (r) => formatDateTime(r.startedAt),
						},
					]}
				/>
			</Card>
		</>
	);
}
