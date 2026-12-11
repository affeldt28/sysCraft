import type { MaintenanceUpdateMode } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { Badge, Card, DataTable, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
	getMaintenanceOverview,
	getWebsiteMaintenance,
	triggerMaintenanceRun,
	upsertMaintenancePolicy,
} from '@/lib/maintenance.functions';
import { unwrap } from '@/lib/providers';

function Field({ label, children }: { label: string; children: ReactNode }) {
	return (
		<label className="block space-y-1.5 text-sm">
			<span>{label}</span>
			{children}
		</label>
	);
}

function MaintenanceTabs({ tab }: { tab: 'overview' | 'schedules' | 'history' }) {
	return (
		<Tabs
			active={tab === 'overview' ? '/maintenance' : `/maintenance/${tab}`}
			items={[
				{ label: 'Overview', href: '/maintenance' },
				{ label: 'Schedules', href: '/maintenance/schedules' },
				{ label: 'History', href: '/maintenance/history' },
			]}
		/>
	);
}

function WordPressTabs({ id, active }: { id: string; active: string }) {
	return (
		<Tabs
			active={active}
			items={[
				'overview',
				'domains',
				'wordpress',
				'staging',
				'maintenance',
				'environments',
				'files',
				'security',
				'settings',
				'logs',
				'activity',
			].map((v) => ({
				label: v === 'wordpress' ? 'WordPress' : v[0]!.toUpperCase() + v.slice(1),
				href: `/websites/${id}${v === 'overview' ? '' : `/${v}`}`,
			}))}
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
			<PageHeader
				title="WordPress Maintenance"
				description="Manage scheduled update policies, pending update checks, and operation-locked execution history."
			/>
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
						<Card title="Scheduled policies">
							<p className="text-2xl font-semibold">
								{(data?.schedules ?? []).filter((s) => s.enabled).length}
							</p>
							<p className="text-xs text-muted-foreground">
								{data?.schedules.length ?? 0} total configured WordPress sites
							</p>
						</Card>
						<Card title="Pending updates">
							<p className="text-2xl font-semibold">
								{data?.pendingSites.length ?? 0}
							</p>
							<p className="text-xs text-muted-foreground">
								Sites reporting available core, plugin, or theme updates
							</p>
						</Card>
						<Card title="Failed runs">
							<p className="text-2xl font-semibold">{data?.failedRuns.length ?? 0}</p>
							<p className="text-xs text-muted-foreground">
								Recent blocked or failed maintenance operations
							</p>
						</Card>
					</div>

					<Card title="Websites with pending updates">
						<DataTable
							rows={(data?.pendingSites ?? []).map((site) => ({
								...site,
								id: site.websiteId,
							}))}
							empty="No pending WordPress updates reported."
							columns={[
								{
									key: 'website',
									label: 'Website',
									value: (row) => row.websiteName,
									render: (row) => (
										<NavLink href={`/websites/${row.websiteId}/maintenance`}>
											{row.websiteName} ({row.primaryDomain})
										</NavLink>
									),
								},
								{
									key: 'server',
									label: 'Server',
									value: (row) => row.serverName,
								},
								{
									key: 'updates',
									label: 'Available',
									value: (row) =>
										`${row.coreUpdates.length} core · ${row.plugins.length} plugins · ${row.themes.length} themes`,
								},
							]}
						/>
					</Card>
				</div>
			)}

			{tab === 'schedules' && (
				<Card title="Maintenance schedules">
					<DataTable
						rows={data?.schedules ?? []}
						empty="No WordPress maintenance schedules configured."
						columns={[
							{
								key: 'website',
								label: 'Website',
								value: (row) => row.websiteName,
								render: (row) => (
									<NavLink href={`/websites/${row.websiteId}/maintenance`}>
										{row.websiteName} ({row.primaryDomain})
									</NavLink>
								),
							},
							{
								key: 'enabled',
								label: 'State',
								value: (row) => (row.enabled ? 'Enabled' : 'Disabled'),
								render: (row) => (
									<Badge status={row.enabled ? 'Succeeded' : 'Stopped'} />
								),
							},
							{
								key: 'schedule',
								label: 'Schedule',
								value: (row) => `${row.scheduleCron} (${row.timezone})`,
							},
							{
								key: 'policies',
								label: 'Policies',
								value: (row) =>
									`Core: ${row.coreMode} · Plugins: ${row.pluginMode} · Themes: ${row.themeMode} · Container: ${row.containerAutoUpdate ? 'auto' : 'manual'}`,
							},
							{
								key: 'nextRun',
								label: 'Next run',
								value: (row) => row.nextRunAt ?? 'Disabled',
							},
						]}
					/>
				</Card>
			)}

			{tab === 'history' && (
				<Card title="Maintenance execution history">
					<DataTable
						rows={data?.runs ?? []}
						empty="No WordPress maintenance runs recorded yet."
						columns={[
							{
								key: 'website',
								label: 'Website',
								value: (row) => row.websiteName ?? row.websiteId,
								render: (row) => (
									<NavLink href={`/websites/${row.websiteId}/maintenance`}>
										{row.websiteName ?? row.websiteId}
									</NavLink>
								),
							},
							{
								key: 'trigger',
								label: 'Trigger',
								value: (row) => row.trigger,
							},
							{
								key: 'status',
								label: 'Status',
								value: (row) => row.status,
								render: (row) => <Badge status={row.status} />,
							},
							{
								key: 'summary',
								label: 'Result',
								value: (row) => row.errorMessage ?? row.summary ?? '—',
							},
							{
								key: 'started',
								label: 'Started',
								value: (row) => row.startedAt,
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
		setContainerAutoUpdate(p.containerAutoUpdate);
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
				title={data?.website ? `${data.website.name} · Maintenance` : 'Maintenance'}
				description={
					data?.website
						? `${data.website.primaryDomain} · Scheduled WordPress updates & locks`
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
						Check updates
					</Button>
					<Button
						type="button"
						disabled={triggerRun.isPending}
						onClick={() => triggerRun.mutate(false)}
					>
						Run maintenance
					</Button>
				</div>
			</PageHeader>
			<WordPressTabs id={id} active={`/websites/${id}/maintenance`} />

			{(query.error || savePolicy.error || triggerRun.error) && (
				<p
					className="mb-4 rounded-md border border-destructive/25 bg-danger-surface px-3 py-2.5 text-xs text-destructive"
					role="alert"
				>
					{(query.error ?? savePolicy.error ?? triggerRun.error)?.message}
				</p>
			)}

			<div className="mb-5 grid gap-5 lg:grid-cols-2">
				<Card title="Maintenance policy">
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
							Enable scheduled maintenance window
						</label>
						<div className="grid gap-3 sm:grid-cols-2">
							<Field label="Cron expression">
								<Input
									required
									value={scheduleCron}
									onChange={(e) => setScheduleCron(e.target.value)}
									placeholder="0 3 * * 0"
								/>
							</Field>
							<Field label="Timezone">
								<Input
									required
									value={timezone}
									onChange={(e) => setTimezone(e.target.value)}
									placeholder="UTC"
								/>
							</Field>
						</div>
						<div className="grid gap-3 sm:grid-cols-3">
							{(
								[
									['WordPress core', coreMode, setCoreMode],
									['Plugins', pluginMode, setPluginMode],
									['Themes', themeMode, setThemeMode],
								] as const
							).map(([label, val, setter]) => (
								<Field key={label} label={label}>
									<SearchableSelect
										value={val}
										onChange={(e) =>
											setter(e.target.value as MaintenanceUpdateMode)
										}
									>
										<option value="manual">Manual only</option>
										<option value="notify">Notify on updates</option>
										<option value="auto">Scheduled automatic</option>
									</SearchableSelect>
								</Field>
							))}
						</div>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={containerAutoUpdate}
								onChange={(event) => setContainerAutoUpdate(event.target.checked)}
							/>
							Automatically refresh the WordPress container image
						</label>
						<p className="text-sm text-muted-foreground">
							The scheduled refresh keeps this site’s PHP version and checks its
							current image tag. Replacing a changed image may briefly interrupt
							service.
						</p>
						<label className="flex items-center gap-2 text-sm">
							<Input
								type="checkbox"
								className="h-4 w-4"
								checked={requireBackup}
								onChange={(e) => setRequireBackup(e.target.checked)}
							/>
							Require recent completed backup before automatic updates
						</label>
						{requireBackup && (
							<Field label="Maximum backup age (hours)">
								<Input
									type="number"
									min={1}
									max={168}
									value={backupMaxAgeHours}
									onChange={(e) => setBackupMaxAgeHours(e.target.value)}
								/>
							</Field>
						)}
						<Button type="submit" disabled={savePolicy.isPending}>
							{savePolicy.isPending ? 'Saving…' : 'Save policy'}
						</Button>
					</form>
				</Card>

				<Card title="Observed update status">
					<dl className="space-y-2 text-sm">
						<div>
							<dt className="text-xs text-muted-foreground">Core updates</dt>
							<dd>
								{pending?.coreUpdates.length
									? pending.coreUpdates.join(', ')
									: 'Up to date'}
							</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">Plugins with updates</dt>
							<dd>{pending?.plugins.length ? pending.plugins.join(', ') : 'None'}</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">Themes with updates</dt>
							<dd>{pending?.themes.length ? pending.themes.join(', ') : 'None'}</dd>
						</div>
						<div>
							<dt className="text-xs text-muted-foreground">Next scheduled run</dt>
							<dd>{data?.policy?.nextRunAt ?? 'Disabled'}</dd>
						</div>
					</dl>
				</Card>
			</div>

			<Card title="Recent maintenance runs">
				<DataTable
					rows={data?.runs ?? []}
					empty="No maintenance runs recorded for this website."
					columns={[
						{ key: 'trigger', label: 'Trigger', value: (r) => r.trigger },
						{
							key: 'status',
							label: 'Status',
							value: (r) => r.status,
							render: (r) => <Badge status={r.status} />,
						},
						{
							key: 'detail',
							label: 'Details',
							value: (r) => r.errorMessage ?? r.summary ?? '—',
						},
						{ key: 'started', label: 'Started', value: (r) => r.startedAt },
					]}
				/>
			</Card>
		</>
	);
}
