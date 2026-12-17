import type { SystemMetrics } from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
	Area,
	AreaChart,
	CartesianGrid,
	Legend,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from 'recharts';
import { LanguageSelect } from '@/components/language-select';
import {
	Badge,
	Card,
	DataTable,
	Empty,
	ErrorState,
	FieldsForm,
	Metric,
	NavLink,
	PageHeader,
	Tabs,
} from '@/components/shared/ui';
import { ThemeSelect } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { RefreshCw } from '@/components/ui/icons';
import { authClient } from '@/lib/auth-client';
import { formatBytes, formatDateTime } from '@/lib/format';
import {
	getInfrastructure,
	getLiveServer,
	getPreferences,
	registerServer,
	updatePreferences,
} from '@/lib/infrastructure.functions';
import { useRuntime } from '@/lib/live-context';
import {
	AgentContainerProvider,
	keys,
	POLL_INTERVAL_MS,
	STALE_AFTER_MS,
	unwrap,
} from '@/lib/providers';
import { m } from '@/paraglide/messages';
import { visibleSettingsTabs } from './about';
import { DockerLogs } from './docker-logs';
import { LifecycleControls, OperationPanel, useOwnership } from './docker-management';
import {
	FleetManagementPanels,
	FleetSummaryMetrics,
	RemoteEnrollmentPanel,
	ServerFleetSettings,
} from './fleet';
import { GithubSettings } from './github';
import { HostPackages } from './host-packages';

const pct = (value: number | null | undefined) =>
	value == null ? 'Unavailable' : `${value.toFixed(1)}%`;
const bytes = (value: number | null | undefined) => formatBytes(value, { unit: 'MiB' });
function useOverview() {
	return useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
		refetchInterval: POLL_INTERVAL_MS,
	});
}
function useNow(intervalMs = 15000) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs]);
	return now;
}
function State({
	query,
	now,
}: {
	query: {
		isPending: boolean;
		error: Error | null;
		isFetching: boolean;
		dataUpdatedAt: number;
		refetch: () => unknown;
	};
	now?: number;
}) {
	const fallbackNow = useNow();
	const currentNow = now ?? fallbackNow;
	if (query.isPending) return <p role="status">Loading infrastructure…</p>;
	if (query.error)
		return (
			<Card>
				<p role="alert">Unable to load infrastructure: {query.error.message}</p>
				{query.dataUpdatedAt > 0 && (
					<p className="text-xs mt-2">
						Any cached values below may be stale. Last successful refresh:{' '}
						{new Date(query.dataUpdatedAt).toLocaleString()}
					</p>
				)}
				<Button variant="outline" onClick={() => void query.refetch()}>
					Retry
				</Button>
			</Card>
		);
	return (
		<p className="text-xs text-muted-foreground my-3">
			{query.isFetching
				? 'Refreshing…'
				: `Updated ${new Date(query.dataUpdatedAt).toLocaleTimeString()}`}{' '}
			· Refreshes every 30 seconds ·{' '}
			{currentNow - query.dataUpdatedAt > STALE_AFTER_MS
				? 'Stale data'
				: 'Live infrastructure'}
		</p>
	);
}
function Metrics({ metrics }: { metrics: SystemMetrics | null }) {
	return (
		<div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-5 my-5">
			<Metric
				label="CPU utilization"
				value={pct(metrics?.cpu_percent)}
				detail="Measured host CPU"
			/>
			<Metric
				label="Memory utilization"
				value={pct(metrics?.memory_percent)}
				detail={`${bytes(metrics?.memory_used_bytes)} used`}
			/>
			<Metric
				label="Disk utilization"
				value={pct(metrics?.disk_percent)}
				detail="Root filesystem"
			/>
			<Metric
				label="Network throughput"
				value={
					metrics?.network_rx_bytes_per_second == null
						? 'Unavailable'
						: `${(metrics.network_rx_bytes_per_second / 1024).toFixed(1)} KiB/s`
				}
				detail={
					metrics?.network_tx_bytes_per_second == null
						? 'Transmit unavailable'
						: `${(metrics.network_tx_bytes_per_second / 1024).toFixed(1)} KiB/s transmitted`
				}
			/>
		</div>
	);
}
export function LiveDashboard() {
	const query = useOverview();
	const now = useNow();
	const rows = query.data?.servers ?? [];
	return (
		<>
			<PageHeader title="Overview" description="Actual host monitoring and Docker discovery.">
				<div className="flex flex-wrap gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={query.isFetching}
						onClick={() => void query.refetch()}
					>
						<RefreshCw
							size={14}
							aria-hidden="true"
							className={query.isFetching ? 'animate-spin' : undefined}
						/>
						{query.isFetching ? 'Refreshing…' : 'Refresh'}
					</Button>
					<Button asChild variant="outline">
						<NavLink href="/websites/new">Add website</NavLink>
					</Button>
					<Button asChild variant="outline">
						<NavLink href="/containers/new">Deploy container</NavLink>
					</Button>
					{rows.length > 0 && (
						<Button asChild>
							<NavLink href="/servers/new">Register server</NavLink>
						</Button>
					)}
				</div>
			</PageHeader>
			<State query={query} now={now} />
			{query.data && (
				<>
					<div className="grid sm:grid-cols-3 gap-5">
						<Metric
							label="Connected servers"
							value={`${rows.filter((row) => row.server.status === 'Connected').length} / ${rows.length}`}
							detail="Registered hosts"
						/>
						<Metric
							label="Discovered containers"
							value={
								rows.some((row) => row.docker.state === 'available')
									? rows.reduce(
											(sum, row) => sum + row.docker.containers.length,
											0,
										)
									: 'Unavailable'
							}
							detail="From available Docker engines only"
						/>
						<Metric
							label="Docker engines"
							value={`${rows.filter((row) => row.docker.state === 'available').length} available`}
							detail="Managed operations enabled"
						/>
					</div>
					<div className="mt-5">
						<FleetSummaryMetrics />
					</div>
					{rows.length === 0 && (
						<Empty
							title="No servers registered"
							description="Register an enrolled agent to begin monitoring."
						>
							<Button asChild>
								<NavLink href="/servers/new">Register server</NavLink>
							</Button>
						</Empty>
					)}
					{rows.map((row) => (
						<section key={row.server.id} className="mt-6">
							<div className="flex gap-3 items-center">
								<NavLink
									href={`/servers/${row.server.id}`}
									className="font-semibold"
								>
									{row.server.name}
								</NavLink>
								<Badge status={row.server.status} />
								<span className="text-xs">Docker {row.docker.state}</span>
							</div>
							{row.error && (
								<p role="alert">
									Agent unavailable · {row.error.replaceAll('_', ' ')} · Last
									success {formatDateTime(row.server.lastConnectedAt, 'never')}
								</p>
							)}
							<Metrics metrics={row.metrics} />
							{row.metrics && (
								<p className="text-xs text-muted-foreground">
									Measured {new Date(row.metrics.timestamp).toLocaleString()}
									{now - row.metrics.timestamp > STALE_AFTER_MS
										? ' · Stale measurement'
										: ''}
								</p>
							)}
						</section>
					))}
					<AuditTable events={query.data.events} />
				</>
			)}
		</>
	);
}
export function LiveServers() {
	const query = useOverview();
	const [selectedServers, setSelectedServers] = useState<string[]>([]);
	function toggleServer(id: string) {
		setSelectedServers((current) =>
			current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
		);
	}
	return (
		<>
			<PageHeader
				title="Servers"
				description="Registered agent connections. Registration does not deploy an agent."
			>
				<Button asChild>
					<NavLink href="/servers/new">Register server</NavLink>
				</Button>
			</PageHeader>
			<State query={query} />
			<HostPackages />
			<FleetSummaryMetrics />
			{query.data && (
				<DataTable
					rows={query.data.servers.map((row) => ({
						...row.server,
						docker: row.docker.state,
					}))}
					columns={[
						{
							key: 'select',
							label: 'Select',
							value: (row) => (selectedServers.includes(row.id) ? 'Selected' : ''),
							render: (row) => (
								<input
									type="checkbox"
									aria-label={`Select ${row.name}`}
									checked={selectedServers.includes(row.id)}
									onChange={() => toggleServer(row.id)}
								/>
							),
						},
						{
							key: 'name',
							label: 'Server',
							value: (row) => row.name,
							render: (row) => (
								<NavLink href={`/servers/${row.id}`}>{row.name}</NavLink>
							),
						},
						{ key: 'hostname', label: 'Hostname', value: (row) => row.hostname },
						{
							key: 'status',
							label: 'Agent',
							value: (row) => row.status,
							render: (row) => <Badge status={row.status} />,
						},
						{ key: 'docker', label: 'Docker', value: (row) => row.docker },
						{
							key: 'updated',
							label: 'Last successful connection',
							value: (row) => formatDateTime(row.lastConnectedAt, 'Never'),
						},
					]}
				/>
			)}
			<div className="mt-6 min-w-0">
				<FleetManagementPanels
					selectedServers={selectedServers}
					showInventoryTable={false}
				/>
			</div>
		</>
	);
}
export function RegisterServer() {
	const client = useQueryClient();
	const navigate = useNavigate();
	const query = useQuery({
		queryKey: keys.preferences,
		queryFn: async () => unwrap(await getPreferences()),
		staleTime: 60000,
	});
	return (
		<>
			<PageHeader
				title="Register server"
				description="Choose a connection enrolled by your operator. No agent is installed and no host configuration is changed."
			/>
			{query.isPending ? (
				<p role="status">Loading enrolled connections…</p>
			) : query.error ? (
				<p role="alert">Unable to load enrolled connections.</p>
			) : (
				<Card title="Register operator-enrolled connection">
					<FieldsForm
						fields={[
							{ name: 'name', label: 'Display name', required: true },
							{ name: 'hostname', label: 'Hostname', required: true },
							{
								name: 'endpointRef',
								label: 'Enrolled connection',
								options: query.data.endpoints,
								required: true,
							},
						]}
						initial={{
							name: '',
							hostname: '',
							endpointRef: query.data.endpoints[0] ?? '',
						}}
						submit="Register server"
						onSave={async (values) => {
							unwrap(
								await registerServer({
									data: {
										name: values.name ?? '',
										hostname: values.hostname ?? '',
										endpointRef: values.endpointRef ?? '',
									},
								}),
							);
							await Promise.all([
								client.invalidateQueries({ queryKey: keys.overview }),
								client.invalidateQueries({ queryKey: keys.fleet }),
							]);
							await navigate({ to: '/servers' });
						}}
					/>
				</Card>
			)}
			<div className="mt-6">
				<RemoteEnrollmentPanel />
			</div>
		</>
	);
}
export function LiveServer({ id, tab }: { id: string; tab: string }) {
	const query = useQuery({
		queryKey: keys.server(id),
		queryFn: async () => unwrap(await getLiveServer({ data: id })),
		refetchInterval: 30000,
	});
	const data = query.data;
	return (
		<>
			<PageHeader
				title={data?.server.name ?? 'Server'}
				description="Actual host information and measurements."
			/>
			<Tabs
				active={`/servers/${id}${tab === 'overview' ? '' : `/${tab}`}`}
				items={['overview', 'metrics', 'services', 'settings'].map((item) => ({
					label: item[0]?.toUpperCase() + item.slice(1),
					href: `/servers/${id}${item === 'overview' ? '' : `/${item}`}`,
				}))}
			/>
			<State query={query} />
			{data && (
				<>
					<div className="flex gap-3 items-center">
						<Badge status={data.server.status} />
						<span>
							Docker {data.docker.state} · Agent{' '}
							{data.server.agentVersion ?? 'unknown'}
						</span>
					</div>
					{data.error && (
						<p role="alert">
							Agent unavailable. Last successful connection:{' '}
							{formatDateTime(data.server.lastConnectedAt, 'Never')}
						</p>
					)}
					{tab === 'settings' ? (
						<>
							<Card title="Connection configuration">
								<p>{data.server.hostname}</p>
								<p className="text-sm text-muted-foreground">
									Operator-enrolled transport settings use protected deployment
									configuration; remote agent enrollment, labels, groups, and
									credential lifecycle are managed below.
								</p>
							</Card>
							<ServerFleetSettings serverId={id} />
						</>
					) : tab === 'services' ? (
						<Card title="Allowlisted system services">
							<p>Service discovery: {data.services.status}</p>
							{data.services.services.map((service) => (
								<p key={service.name}>
									{service.name}: {service.active_state ?? 'Unknown'} /{' '}
									{service.sub_state ?? 'Unknown'}
								</p>
							))}
						</Card>
					) : (
						<>
							<Metrics metrics={data.metrics} />
							{data.info && (
								<Card title="System information">
									{data.infoUpdatedAt && (
										<p className="text-xs text-muted-foreground mb-4">
											System information updated{' '}
											{new Date(data.infoUpdatedAt).toLocaleString()} ·
											Refreshes every five minutes
										</p>
									)}
									<dl className="grid sm:grid-cols-2 gap-3 text-sm">
										{Object.entries(data.info).map(([key, value]) => (
											<div key={key}>
												<dt className="text-muted-foreground">
													{key.replaceAll('_', ' ')}
												</dt>
												<dd>{value ?? 'Unavailable'}</dd>
											</div>
										))}
									</dl>
								</Card>
							)}
							{tab === 'metrics' && (
								<Card title="Recorded utilization">
									<p className="text-xs text-muted-foreground">
										At most one sample per minute, retained for seven days. Gaps
										indicate missing measurements.
									</p>
									{data.history.length < 2 ? (
										<p className="mt-3">Collecting history…</p>
									) : (
										<div className="h-64 mt-4">
											<ResponsiveContainer width="100%" height="100%">
												<AreaChart
													data={[...data.history]
														.reverse()
														.map((row) => ({
															...row,
															time: new Date(
																row.timestamp,
															).toLocaleTimeString(),
														}))}
												>
													<CartesianGrid stroke="var(--border)" />
													<XAxis
														dataKey="time"
														tick={{ fill: 'var(--muted-foreground)' }}
													/>
													<YAxis
														domain={[0, 100]}
														tick={{ fill: 'var(--muted-foreground)' }}
													/>
													<Tooltip
														itemStyle={{ color: 'var(--foreground)' }}
														labelStyle={{ color: 'var(--foreground)' }}
														contentStyle={{
															background: 'var(--card)',
															color: 'var(--foreground)',
															border: '1px solid var(--border)',
															borderRadius: 'var(--radius)',
														}}
													/>
													<Legend
														formatter={(value) => (
															<span
																style={{
																	color: 'var(--foreground)',
																}}
															>
																{value}
															</span>
														)}
													/>
													{['cpu', 'memory', 'disk'].map((key, index) => (
														<Area
															key={key}
															dataKey={key}
															name={
																['CPU %', 'Memory %', 'Disk %'][
																	index
																]
															}
															fill="transparent"
															stroke={
																[
																	'var(--chart-1)',
																	'var(--chart-2)',
																	'var(--chart-3)',
																][index]
															}
															strokeDasharray={
																['0', '6 3', '2 3'][index]
															}
															isAnimationActive={false}
															connectNulls={false}
														/>
													))}
												</AreaChart>
											</ResponsiveContainer>
										</div>
									)}
								</Card>
							)}
							<Card title="Filesystems">
								<DataTable
									rows={data.disks.map((disk, index) => ({
										...disk,
										id: String(index),
									}))}
									columns={[
										{
											key: 'mount',
											label: 'Mount',
											value: (row) => row.mount_point,
										},
										{
											key: 'fs',
											label: 'Filesystem',
											value: (row) => row.filesystem,
										},
										{
											key: 'used',
											label: 'Used',
											value: (row) => bytes(row.used_bytes),
										},
										{
											key: 'total',
											label: 'Total',
											value: (row) => bytes(row.total_bytes),
										},
									]}
								/>
							</Card>
						</>
					)}
				</>
			)}
		</>
	);
}
export function LiveContainerPage({ encoded, tab }: { encoded: string; tab: string }) {
	const [serverId = '', id = ''] = encoded.split('~');
	const provider = new AgentContainerProvider(serverId);
	const ownership = useOwnership(serverId);
	const resourceId = ownership.data?.find(
		(row) => row.kind === 'container' && row.dockerId === id,
	)?.id;
	const query = useQuery({
		queryKey: keys.container(serverId, id),
		queryFn: () => provider.get(id),
		refetchInterval: 30000,
	});
	const data = query.data;
	return (
		<>
			<PageHeader
				title={data?.detail.name?.replace(/^\//, '') ?? 'Container'}
				description="Docker information and managed lifecycle operations. Environment values are redacted."
			/>
			<Tabs
				active={`/containers/${encoded}${tab === 'overview' ? '' : `/${tab}`}`}
				items={[
					'overview',
					'metrics',
					'logs',
					'settings',
					'networks',
					'volumes',
					'environment',
					'activity',
				].map((item) => ({
					label: item[0]?.toUpperCase() + item.slice(1),
					href: `/containers/${encoded}${item === 'overview' ? '' : `/${item}`}`,
				}))}
			/>
			<State query={query} />
			{data && (
				<LifecycleControls
					serverId={serverId}
					dockerId={id}
					labels={data.detail.labels}
					running={data.detail.state.running === true}
				/>
			)}
			{resourceId && <OperationPanel serverId={serverId} resourceId={resourceId} />}
			{tab === 'logs' ? (
				<DockerLogs serverId={serverId} id={id} />
			) : tab === 'activity' ? null : (
				data && (
					<>
						{['overview', 'metrics'].includes(tab) && (
							<div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-5 mb-4">
								<Metric
									label="CPU"
									value={pct(data.stats?.cpu_percent)}
									detail="Docker CPU (may exceed 100% across cores)"
								/>
								<Metric
									label="Memory"
									value={bytes(data.stats?.memory_used_bytes)}
									detail={`Limit: ${bytes(data.stats?.memory_limit_bytes)}`}
								/>
								<Metric
									label="Network received"
									value={bytes(data.stats?.network_rx_bytes)}
									detail={`Sent: ${bytes(data.stats?.network_tx_bytes)}`}
								/>
								<Metric
									label="Block I/O read"
									value={bytes(data.stats?.block_read_bytes)}
									detail={`Written: ${bytes(data.stats?.block_write_bytes)}`}
								/>
								<Metric
									label="Health"
									value={data.detail.state.health ?? 'No healthcheck'}
									detail={data.detail.state.status ?? 'Unknown state'}
								/>
								<Metric
									label="Uptime"
									value={
										data.detail.state.running &&
										data.detail.state.started_at &&
										Number.isFinite(Date.parse(data.detail.state.started_at))
											? `${Math.max(0, Math.floor((Date.now() - Date.parse(data.detail.state.started_at)) / 60000))} min`
											: 'Not running'
									}
									detail="Since Docker last started this container"
								/>
							</div>
						)}
						{data.stats?.timestamp && (
							<p className="text-xs text-muted-foreground mb-4">
								Measured {new Date(data.stats.timestamp).toLocaleString()}
							</p>
						)}
						{!data.stats && (
							<p className="my-4 text-xs leading-relaxed text-muted-foreground">
								Docker statistics are unavailable for this container.
							</p>
						)}
						{tab !== 'metrics' && (
							<Card title="Container details">
								{['overview', 'settings'].includes(tab) && (
									<dl className="grid sm:grid-cols-2 gap-4 text-sm">
										{Object.entries({
											Image: data.detail.image,
											Status: data.detail.state.status ?? 'Unavailable',
											'Restart policy':
												data.detail.restart_policy ?? 'Unavailable',
											'Memory limit':
												data.detail.limits.memory_bytes === 0
													? 'Unlimited'
													: bytes(data.detail.limits.memory_bytes),
											'CPU limit':
												data.detail.limits.nano_cpus == null
													? 'Unavailable'
													: data.detail.limits.nano_cpus === 0
														? 'Unlimited'
														: `${data.detail.limits.nano_cpus / 1e9} cores`,
										}).map(([label, value]) => (
											<div key={label}>
												<dt className="text-muted-foreground">{label}</dt>
												<dd className="break-all">{value}</dd>
											</div>
										))}
									</dl>
								)}
								{['overview', 'settings', 'environment'].includes(tab) && (
									<>
										<h3 className="mt-5 mb-2">Environment variables</h3>
										<p className="text-xs text-muted-foreground mb-2">
											Values are redacted by the agent.
										</p>
										<ul className="text-xs font-mono">
											{data.detail.environment?.map((value) => (
												<li key={value}>{value}</li>
											))}
										</ul>
									</>
								)}
								{['overview', 'settings', 'networks'].includes(tab) && (
									<>
										<h3 className="mt-5 mb-2">Networks</h3>
										{data.detail.networks?.map((network) => (
											<p key={network.name} className="text-sm">
												{network.name} ·{' '}
												{network.ip_address ?? 'Address unavailable'}
											</p>
										))}
									</>
								)}
								{['overview', 'settings', 'volumes'].includes(tab) && (
									<>
										<h3 className="mt-5 mb-2">Mounts</h3>
										{data.detail.mounts?.length ? (
											data.detail.mounts.map((mount) => (
												<p key={mount.destination} className="text-sm">
													{mount.destination} · {mount.type} ·{' '}
													{mount.read_write ? 'Read/write' : 'Read only'}
												</p>
											))
										) : (
											<p className="text-sm text-muted-foreground">
												No mounts reported
											</p>
										)}
									</>
								)}
							</Card>
						)}
					</>
				)
			)}
		</>
	);
}
type Events = NonNullable<Awaited<ReturnType<typeof getInfrastructure>>['data']>['events'];
function AuditTable({ events }: { events: Events }) {
	return (
		<Card title="Recent audit events">
			<DataTable
				rows={events}
				columns={[
					{
						key: 'time',
						label: 'Time',
						value: (row) => new Date(row.timestamp).toLocaleString(),
					},
					{ key: 'action', label: 'Action', value: (row) => row.action },
					{ key: 'actor', label: 'Actor', value: (row) => row.actor },
					{ key: 'result', label: 'Result', value: (row) => row.result },
				]}
			/>
		</Card>
	);
}
export function LiveAudit() {
	const query = useOverview();
	return (
		<>
			<PageHeader title="Audit activity" description="Actual application audit events." />
			<State query={query} />
			<OperationPanel />
			{query.data && <AuditTable events={query.data.events} />}
		</>
	);
}
export type SettingsSection = 'general' | 'appearance' | 'account' | 'api' | 'advanced';

function getSettingsHeader(section: SettingsSection): { title: string; description: string } {
	switch (section) {
		case 'general':
			return {
				title: 'Application settings',
				description: 'Persistent control-plane configuration and active account session.',
			};
		case 'appearance':
			return {
				title: m.settings_appearance_title(),
				description: m.settings_appearance_desc(),
			};
		case 'account':
			return {
				title: 'Account & session',
				description: 'Signed-in identity, role summary, and session controls.',
			};
		case 'api':
			return {
				title: 'Integrations & API',
				description: 'External GitHub App integration and connected repositories.',
			};
		case 'advanced':
			return {
				title: 'Advanced settings',
				description: 'Control-plane diagnostics, enrollment, and operational links.',
			};
	}
}

const activeTabHrefBySection: Record<SettingsSection, string> = {
	general: '/settings',
	appearance: '/settings/appearance',
	account: '/settings/account',
	api: '/settings/api',
	advanced: '/settings',
};

export function LiveSettings({ section = 'general' }: { section?: SettingsSection } = {}) {
	const { user } = useRuntime();
	const client = useQueryClient();
	const canManageSettings = Boolean(
		user?.isAdmin || user?.permissions?.includes('settings.manage'),
	);
	const query = useQuery({
		queryKey: keys.preferences,
		enabled: canManageSettings && (section === 'general' || section === 'advanced'),
		queryFn: async () => unwrap(await getPreferences()),
	});
	const header = getSettingsHeader(section);
	const showAccountCard = section === 'general' || section === 'account';
	return (
		<>
			<PageHeader title={header.title} description={header.description} />
			<Tabs
				items={visibleSettingsTabs(user)}
				active={activeTabHrefBySection[section]}
				label="Settings sections"
			/>
			{section === 'general' && canManageSettings && query.data && (
				<Card>
					<FieldsForm
						successMessage="Settings saved."
						initial={{
							appName: query.data.appName,
							defaultDomain: query.data.defaultDomain ?? '',
						}}
						fields={[
							{ name: 'appName', label: 'Application name', required: true },
							{
								name: 'defaultDomain',
								label: 'Default website domain',
								placeholder: 'mydomain.com',
								hint: 'Optional base domain used to generate default hostnames such as <random>.mydomain.com.',
							},
						]}
						onSave={async (values) => {
							unwrap(
								await updatePreferences({
									data: {
										appName: values.appName ?? 'SysCraft',
										defaultDomain: (values.defaultDomain ?? '').trim(),
									},
								}),
							);
							await client.invalidateQueries({ queryKey: keys.preferences });
						}}
					/>
				</Card>
			)}
			{section === 'general' && !canManageSettings && (
				<Card title="Application configuration">
					<p className="text-sm text-muted-foreground">
						Global application configuration requires settings management permission.
						Use the tabs above to manage your theme and account session.
					</p>
				</Card>
			)}
			{section === 'appearance' && (
				<Card title={m.settings_appearance_title()}>
					<div className="divide-y">
						<div className="flex flex-wrap items-center justify-between gap-4 pb-4">
							<div>
								<h3 className="text-sm font-medium">
									{m.settings_appearance_theme()}
								</h3>
								<p className="text-sm text-muted-foreground mt-1">
									{m.settings_appearance_theme_desc()}
								</p>
							</div>
							<ThemeSelect />
						</div>
						<div className="flex flex-wrap items-center justify-between gap-4 pt-4">
							<div>
								<h3 className="text-sm font-medium">{m.lang_label()}</h3>
								<p className="text-sm text-muted-foreground mt-1">
									{m.lang_description()}
								</p>
							</div>
							<LanguageSelect />
						</div>
					</div>
				</Card>
			)}
			{showAccountCard && (
				<Card title="Account">
					<div className="flex flex-wrap items-center gap-2.5">
						<p>
							{user?.name} · {user?.email}
						</p>
						<Badge status={user?.roleName ?? 'Administrator'} />
					</div>
					<Button
						className="mt-4"
						variant="outline"
						onClick={async () => {
							await authClient.signOut();
							window.location.assign('/login');
						}}
					>
						Sign out
					</Button>
				</Card>
			)}
			{section === 'api' &&
				(canManageSettings ? (
					<GithubSettings />
				) : (
					<Card title="Integrations">
						<p className="text-sm text-muted-foreground">
							Settings management permission is required to configure external
							integrations.
						</p>
					</Card>
				))}
			{section === 'advanced' && (
				<Card title="Control-plane maintenance & diagnostics">
					<p className="text-sm text-muted-foreground mb-4">
						Review system health, enrolled agent connections, and storage backends.
					</p>
					<div className="flex flex-wrap gap-2">
						<Button asChild variant="outline">
							<NavLink href="/servers">Servers &amp; fleet</NavLink>
						</Button>
						<Button asChild variant="outline">
							<NavLink href="/backups/storage">Backup storage</NavLink>
						</Button>
						<Button asChild variant="outline">
							<NavLink href="/activity">Audit log</NavLink>
						</Button>
					</div>
				</Card>
			)}
			{canManageSettings && query.error && (
				<ErrorState error={query.error} fallback="Settings are unavailable." />
			)}
		</>
	);
}
