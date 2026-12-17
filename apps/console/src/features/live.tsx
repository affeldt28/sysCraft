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
	translateStatus,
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
import { getLocale } from '@/paraglide/runtime';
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
	value == null ? m.common_unavailable() : `${value.toFixed(1)}%`;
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
	const locale = getLocale();
	if (query.isPending) return <p role="status">{m.live_loading_infra()}</p>;
	if (query.error)
		return (
			<Card>
				<p role="alert">{m.live_unable_to_load_infra({ message: query.error.message })}</p>
				{query.dataUpdatedAt > 0 && (
					<p className="text-xs mt-2">
						{m.live_stale_cache_note({
							time: new Date(query.dataUpdatedAt).toLocaleString(locale),
						})}
					</p>
				)}
				<Button variant="outline" onClick={() => void query.refetch()}>
					{m.common_retry()}
				</Button>
			</Card>
		);
	return (
		<p className="text-xs text-muted-foreground my-3">
			{query.isFetching
				? m.live_refreshing()
				: m.live_updated_at({
						time: new Date(query.dataUpdatedAt).toLocaleTimeString(locale),
					})}{' '}
			· {m.live_refresh_interval()} ·{' '}
			{currentNow - query.dataUpdatedAt > STALE_AFTER_MS
				? m.live_stale_data()
				: m.live_live_infra()}
		</p>
	);
}
function Metrics({ metrics }: { metrics: SystemMetrics | null }) {
	return (
		<div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-5 my-5">
			<Metric
				label={m.live_cpu_util()}
				value={pct(metrics?.cpu_percent)}
				detail={m.live_cpu_detail()}
			/>
			<Metric
				label={m.live_mem_util()}
				value={pct(metrics?.memory_percent)}
				detail={m.live_mem_detail({ used: bytes(metrics?.memory_used_bytes) })}
			/>
			<Metric
				label={m.live_disk_util()}
				value={pct(metrics?.disk_percent)}
				detail={m.live_disk_detail()}
			/>
			<Metric
				label={m.live_net_throughput()}
				value={
					metrics?.network_rx_bytes_per_second == null
						? m.common_unavailable()
						: `${(metrics.network_rx_bytes_per_second / 1024).toFixed(1)} KiB/s`
				}
				detail={
					metrics?.network_tx_bytes_per_second == null
						? m.live_net_transmit_unavailable()
						: m.live_net_transmitted({
								rate: (metrics.network_tx_bytes_per_second / 1024).toFixed(1),
							})
				}
			/>
		</div>
	);
}
export function LiveDashboard() {
	const query = useOverview();
	const now = useNow();
	const rows = query.data?.servers ?? [];
	const locale = getLocale();
	return (
		<>
			<PageHeader title={m.nav_overview()} description={m.live_overview_desc()}>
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
						{query.isFetching ? m.live_refreshing() : m.live_refresh()}
					</Button>
					<Button asChild variant="outline">
						<NavLink href="/websites/new">{m.nav_add_website()}</NavLink>
					</Button>
					<Button asChild variant="outline">
						<NavLink href="/containers/new">{m.nav_deploy_container()}</NavLink>
					</Button>
					{rows.length > 0 && (
						<Button asChild>
							<NavLink href="/servers/new">{m.nav_register_server()}</NavLink>
						</Button>
					)}
				</div>
			</PageHeader>
			<State query={query} now={now} />
			{query.data && (
				<>
					<div className="grid sm:grid-cols-3 gap-5">
						<Metric
							label={m.live_connected_servers()}
							value={`${rows.filter((row) => row.server.status === 'Connected').length} / ${rows.length}`}
							detail={m.live_registered_hosts()}
						/>
						<Metric
							label={m.live_discovered_containers()}
							value={
								rows.some((row) => row.docker.state === 'available')
									? rows.reduce(
											(sum, row) => sum + row.docker.containers.length,
											0,
										)
									: m.common_unavailable()
							}
							detail={m.live_available_docker_only()}
						/>
						<Metric
							label={m.live_docker_engines()}
							value={m.live_docker_available_count({
								count: rows.filter((row) => row.docker.state === 'available')
									.length,
							})}
							detail={m.live_managed_ops_enabled()}
						/>
					</div>
					<div className="mt-5">
						<FleetSummaryMetrics />
					</div>
					{rows.length === 0 && (
						<Empty
							title={m.live_no_servers_title()}
							description={m.live_no_servers_desc()}
						>
							<Button asChild>
								<NavLink href="/servers/new">{m.nav_register_server()}</NavLink>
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
								<span className="text-xs">
									{m.live_docker_state({
										state: translateStatus(row.docker.state),
									})}
								</span>
							</div>
							{row.error && (
								<p role="alert">
									{m.live_agent_unavailable_summary({
										error: row.error.replaceAll('_', ' '),
										time: formatDateTime(row.server.lastConnectedAt),
									})}
								</p>
							)}
							<Metrics metrics={row.metrics} />
							{row.metrics && (
								<p className="text-xs text-muted-foreground">
									{m.live_measured_at({
										time: new Date(row.metrics.timestamp).toLocaleString(
											locale,
										),
									})}
									{now - row.metrics.timestamp > STALE_AFTER_MS
										? m.live_stale_measurement()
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
			<PageHeader title={m.nav_servers()} description={m.live_servers_desc()}>
				<Button asChild>
					<NavLink href="/servers/new">{m.nav_register_server()}</NavLink>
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
							label: m.fleet_col_select(),
							value: (row) =>
								selectedServers.includes(row.id) ? m.fleet_selected() : '',
							render: (row) => (
								<input
									type="checkbox"
									aria-label={m.fleet_select_server_aria({ name: row.name })}
									checked={selectedServers.includes(row.id)}
									onChange={() => toggleServer(row.id)}
								/>
							),
						},
						{
							key: 'name',
							label: m.github_server_label(),
							value: (row) => row.name,
							render: (row) => (
								<NavLink href={`/servers/${row.id}`}>{row.name}</NavLink>
							),
						},
						{
							key: 'hostname',
							label: m.live_col_hostname(),
							value: (row) => row.hostname,
						},
						{
							key: 'status',
							label: m.live_col_agent(),
							value: (row) => translateStatus(row.status),
							render: (row) => <Badge status={row.status} />,
						},
						{
							key: 'docker',
							label: 'Docker',
							value: (row) => translateStatus(row.docker),
						},
						{
							key: 'updated',
							label: m.live_col_last_connection(),
							value: (row) => formatDateTime(row.lastConnectedAt),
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
				title={m.nav_register_server()}
				description={m.live_register_server_desc()}
			/>
			{query.isPending ? (
				<p role="status">{m.live_loading_connections()}</p>
			) : query.error ? (
				<p role="alert">{m.live_error_loading_connections()}</p>
			) : (
				<Card title={m.live_register_card_title()}>
					<FieldsForm
						fields={[
							{ name: 'name', label: m.live_field_display_name(), required: true },
							{ name: 'hostname', label: m.live_col_hostname(), required: true },
							{
								name: 'endpointRef',
								label: m.live_field_enrolled_connection(),
								options: query.data.endpoints,
								required: true,
							},
						]}
						initial={{
							name: '',
							hostname: '',
							endpointRef: query.data.endpoints[0] ?? '',
						}}
						submit={m.nav_register_server()}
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
	const locale = getLocale();
	const serverTabLabels: Record<string, () => string> = {
		overview: () => m.nav_overview(),
		metrics: () => m.nav_metrics(),
		services: () => m.nav_services(),
		settings: () => m.nav_settings(),
	};
	return (
		<>
			<PageHeader
				title={data?.server.name ?? m.live_server_default_title()}
				description={m.live_server_desc()}
			/>
			<Tabs
				active={`/servers/${id}${tab === 'overview' ? '' : `/${tab}`}`}
				items={['overview', 'metrics', 'services', 'settings'].map((item) => ({
					label: serverTabLabels[item]?.() ?? item,
					href: `/servers/${id}${item === 'overview' ? '' : `/${item}`}`,
				}))}
			/>
			<State query={query} />
			{data && (
				<>
					<div className="flex gap-3 items-center">
						<Badge status={data.server.status} />
						<span>
							{m.live_docker_agent_summary({
								docker: translateStatus(data.docker.state),
								agent: data.server.agentVersion ?? m.status_unknown(),
							})}
						</span>
					</div>
					{data.error && (
						<p role="alert">
							{m.live_agent_unavailable_detail({
								time: formatDateTime(data.server.lastConnectedAt),
							})}
						</p>
					)}
					{tab === 'settings' ? (
						<>
							<Card title={m.live_connection_config_title()}>
								<p>{data.server.hostname}</p>
								<p className="text-sm text-muted-foreground">
									{m.live_connection_config_desc()}
								</p>
							</Card>
							<ServerFleetSettings serverId={id} />
						</>
					) : tab === 'services' ? (
						<Card title={m.live_services_title()}>
							<p>
								{m.live_service_discovery({
									status: translateStatus(data.services.status),
								})}
							</p>
							{data.services.services.map((service) => (
								<p key={service.name}>
									{service.name}: {service.active_state ?? m.status_unknown()} /{' '}
									{service.sub_state ?? m.status_unknown()}
								</p>
							))}
						</Card>
					) : (
						<>
							<Metrics metrics={data.metrics} />
							{data.info && (
								<Card title={m.live_system_info_title()}>
									{data.infoUpdatedAt && (
										<p className="text-xs text-muted-foreground mb-4">
											{m.live_system_info_updated({
												time: new Date(data.infoUpdatedAt).toLocaleString(
													locale,
												),
											})}
										</p>
									)}
									<dl className="grid sm:grid-cols-2 gap-3 text-sm">
										{Object.entries(data.info).map(([key, value]) => (
											<div key={key}>
												<dt className="text-muted-foreground">
													{key.replaceAll('_', ' ')}
												</dt>
												<dd>{value ?? m.common_unavailable()}</dd>
											</div>
										))}
									</dl>
								</Card>
							)}
							{tab === 'metrics' && (
								<Card title={m.live_recorded_utilization()}>
									<p className="text-xs text-muted-foreground">
										{m.live_recorded_utilization_desc()}
									</p>
									{data.history.length < 2 ? (
										<p className="mt-3">{m.live_collecting_history()}</p>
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
															).toLocaleTimeString(locale),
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
																[
																	m.live_chart_cpu(),
																	m.live_chart_memory(),
																	m.live_chart_disk(),
																][index]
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
							<Card title={m.live_filesystems_title()}>
								<DataTable
									rows={data.disks.map((disk, index) => ({
										...disk,
										id: String(index),
									}))}
									columns={[
										{
											key: 'mount',
											label: m.live_col_mount(),
											value: (row) => row.mount_point,
										},
										{
											key: 'fs',
											label: m.live_col_filesystem(),
											value: (row) => row.filesystem,
										},
										{
											key: 'used',
											label: m.live_col_used(),
											value: (row) => bytes(row.used_bytes),
										},
										{
											key: 'total',
											label: m.live_col_total(),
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
	const containerTabLabels: Record<string, () => string> = {
		overview: () => m.nav_overview(),
		metrics: () => m.nav_metrics(),
		logs: () => m.nav_logs(),
		settings: () => m.nav_settings(),
		networks: () => m.nav_networks(),
		volumes: () => m.nav_volumes(),
		environment: () => m.nav_environments(),
		activity: () => m.nav_activity(),
	};
	return (
		<>
			<PageHeader
				title={data?.detail.name?.replace(/^\//, '') ?? m.live_container_default_title()}
				description={m.live_container_desc()}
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
					label: containerTabLabels[item]?.() ?? item,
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
									label={m.live_metric_cpu()}
									value={pct(data.stats?.cpu_percent)}
									detail={m.live_metric_docker_cpu_detail()}
								/>
								<Metric
									label={m.live_metric_memory()}
									value={bytes(data.stats?.memory_used_bytes)}
									detail={m.live_metric_limit({
										limit: bytes(data.stats?.memory_limit_bytes),
									})}
								/>
								<Metric
									label={m.live_metric_net_rx()}
									value={bytes(data.stats?.network_rx_bytes)}
									detail={m.live_metric_net_tx({
										sent: bytes(data.stats?.network_tx_bytes),
									})}
								/>
								<Metric
									label={m.live_metric_block_read()}
									value={bytes(data.stats?.block_read_bytes)}
									detail={m.live_metric_block_write({
										written: bytes(data.stats?.block_write_bytes),
									})}
								/>
								<Metric
									label={m.live_metric_health()}
									value={data.detail.state.health ?? m.live_no_healthcheck()}
									detail={
										data.detail.state.status
											? translateStatus(data.detail.state.status)
											: m.live_unknown_state()
									}
								/>
								<Metric
									label={m.live_metric_uptime()}
									value={
										data.detail.state.running &&
										data.detail.state.started_at &&
										Number.isFinite(Date.parse(data.detail.state.started_at))
											? m.live_uptime_minutes({
													minutes: Math.max(
														0,
														Math.floor(
															(Date.now() -
																Date.parse(
																	data.detail.state.started_at,
																)) /
																60000,
														),
													),
												})
											: m.live_not_running()
									}
									detail={m.live_uptime_detail()}
								/>
							</div>
						)}
						{data.stats?.timestamp && (
							<p className="text-xs text-muted-foreground mb-4">
								{m.live_measured_at({
									time: formatDateTime(data.stats.timestamp),
								})}
							</p>
						)}
						{!data.stats && (
							<p className="my-4 text-xs leading-relaxed text-muted-foreground">
								{m.live_stats_unavailable()}
							</p>
						)}
						{tab !== 'metrics' && (
							<Card title={m.live_container_details_title()}>
								{['overview', 'settings'].includes(tab) && (
									<dl className="grid sm:grid-cols-2 gap-4 text-sm">
										{Object.entries({
											[m.live_detail_image()]: data.detail.image,
											Status: data.detail.state.status
												? translateStatus(data.detail.state.status)
												: m.common_unavailable(),
											[m.live_detail_restart_policy()]:
												data.detail.restart_policy ??
												m.common_unavailable(),
											[m.live_detail_memory_limit()]:
												data.detail.limits.memory_bytes === 0
													? m.live_unlimited()
													: bytes(data.detail.limits.memory_bytes),
											[m.live_detail_cpu_limit()]:
												data.detail.limits.nano_cpus == null
													? m.common_unavailable()
													: data.detail.limits.nano_cpus === 0
														? m.live_unlimited()
														: m.fleet_metric_cpu_value({
																cores:
																	data.detail.limits.nano_cpus /
																	1e9,
															}),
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
										<h3 className="mt-5 mb-2">{m.live_env_vars_title()}</h3>
										<p className="text-xs text-muted-foreground mb-2">
											{m.live_env_vars_redacted()}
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
										<h3 className="mt-5 mb-2">{m.nav_networks()}</h3>
										{data.detail.networks?.map((network) => (
											<p key={network.name} className="text-sm">
												{network.name} ·{' '}
												{network.ip_address ?? m.live_address_unavailable()}
											</p>
										))}
									</>
								)}
								{['overview', 'settings', 'volumes'].includes(tab) && (
									<>
										<h3 className="mt-5 mb-2">{m.live_mounts_title()}</h3>
										{data.detail.mounts?.length ? (
											data.detail.mounts.map((mount) => (
												<p key={mount.destination} className="text-sm">
													{mount.destination} · {mount.type} ·{' '}
													{mount.read_write
														? m.live_read_write()
														: m.status_read_only()}
												</p>
											))
										) : (
											<p className="text-sm text-muted-foreground">
												{m.live_no_mounts()}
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
		<Card title={m.live_audit_recent_title()}>
			<DataTable
				rows={events}
				columns={[
					{
						key: 'time',
						label: m.live_col_time(),
						value: (row) => formatDateTime(row.timestamp),
					},
					{ key: 'action', label: m.live_col_action(), value: (row) => row.action },
					{ key: 'actor', label: m.live_col_actor(), value: (row) => row.actor },
					{
						key: 'result',
						label: m.live_col_result(),
						value: (row) => translateStatus(row.result),
					},
				]}
			/>
		</Card>
	);
}
export function LiveAudit() {
	const query = useOverview();
	return (
		<>
			<PageHeader title={m.live_audit_title()} description={m.live_audit_desc()} />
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
				title: m.settings_general_title(),
				description: m.settings_general_desc(),
			};
		case 'appearance':
			return {
				title: m.settings_appearance_title(),
				description: m.settings_appearance_desc(),
			};
		case 'account':
			return {
				title: m.settings_account_title(),
				description: m.settings_account_desc(),
			};
		case 'api':
			return {
				title: m.settings_api_title(),
				description: m.settings_api_desc(),
			};
		case 'advanced':
			return {
				title: m.settings_advanced_title(),
				description: m.settings_advanced_desc(),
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
				label={m.settings_tabs_aria()}
			/>
			{section === 'general' && canManageSettings && query.data && (
				<Card>
					<FieldsForm
						successMessage={m.ui_settings_saved()}
						initial={{
							appName: query.data.appName,
							defaultDomain: query.data.defaultDomain ?? '',
						}}
						fields={[
							{
								name: 'appName',
								label: m.settings_field_app_name(),
								required: true,
							},
							{
								name: 'defaultDomain',
								label: m.settings_field_default_domain(),
								placeholder: 'mydomain.com',
								hint: m.settings_field_default_domain_hint(),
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
				<Card title={m.settings_config_card_title()}>
					<p className="text-sm text-muted-foreground">
						{m.settings_config_permission_required()}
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
				<Card title={m.nav_account()}>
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
						{m.shell_sign_out()}
					</Button>
				</Card>
			)}
			{section === 'api' &&
				(canManageSettings ? (
					<GithubSettings />
				) : (
					<Card title={m.settings_tab_integrations()}>
						<p className="text-sm text-muted-foreground">
							{m.settings_integrations_permission_required()}
						</p>
					</Card>
				))}
			{section === 'advanced' && (
				<Card
					title={m.settings_advanced_card_title()}
					description={m.settings_advanced_card_desc()}
				>
					<div className="flex flex-wrap gap-2">
						<Button asChild variant="outline">
							<NavLink href="/servers">{m.settings_advanced_servers_fleet()}</NavLink>
						</Button>
						<Button asChild variant="outline">
							<NavLink href="/backups/storage">
								{m.settings_advanced_backup_storage()}
							</NavLink>
						</Button>
						<Button asChild variant="outline">
							<NavLink href="/activity">{m.settings_advanced_audit_log()}</NavLink>
						</Button>
					</div>
				</Card>
			)}
			{canManageSettings && query.error && (
				<ErrorState error={query.error} fallback={m.settings_error_unavailable()} />
			)}
		</>
	);
}
