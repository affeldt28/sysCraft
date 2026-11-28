import type { SystemMetrics } from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMatches } from '@tanstack/react-router';
import { type ReactNode } from 'react';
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
import {
	Badge,
	Card,
	DataTable,
	Empty,
	FieldsForm,
	Metric,
	NavLink,
	PageHeader,
	Tabs,
} from '@/components/shared/ui';
import { ThemeSelect } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import {
	getInfrastructure,
	getLiveServer,
	getPreferences,
	registerServer,
	updatePreferences,
} from '@/lib/infrastructure.functions';
import { useRuntime } from '@/lib/live-context';
import { containerProvider, keys, unwrap } from '@/lib/providers';
import { BackupHosting } from './backup-hosting';
import { DatabaseHosting } from './database-hosting';
import { DockerLogs } from './docker-logs';
import {
	DeployContainer,
	DockerInventory,
	LifecycleControls,
	ManagedContainerList,
	OperationPanel,
	useOwnership,
} from './docker-management';
import { GithubSettings } from './github';
import { LiveSecurity } from './security-live';
import { LiveSecurityNotifications } from './security-notifications';
import { CreateHostedWebsite, HostedWebsite, HostedWebsites } from './website-hosting';

const pct = (value: number | null | undefined) =>
	value == null ? 'Unavailable' : `${value.toFixed(1)}%`;
const bytes = (value: number | null | undefined) =>
	value == null ? 'Unavailable' : `${(value / 1024 / 1024).toFixed(1)} MiB`;
function useOverview() {
	return useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
		refetchInterval: 30000,
	});
}
function State({
	query,
}: {
	query: {
		isPending: boolean;
		error: Error | null;
		isFetching: boolean;
		dataUpdatedAt: number;
		refetch: () => unknown;
	};
}) {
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
			{Date.now() - query.dataUpdatedAt > 60000 ? 'Stale data' : 'Live infrastructure'}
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
export function LivePages({ children }: { children: ReactNode }) {
	const { mode } = useRuntime();
	// Follow the same committed matches as Outlet while the next route is loading.
	const path = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? '/' });
	if (mode === 'demo') return children;
	const parts = path.split('/').filter(Boolean);
	if (parts[0] === 'notifications') return <LiveSecurityNotifications />;
	if (parts[0] === 'security') return <LiveSecurity tab={parts[1] ?? 'overview'} />;
	if (parts[0] === 'servers')
		return parts[1] === 'new' ? (
			<RegisterServer />
		) : parts[1] ? (
			<LiveServer id={parts[1]} tab={parts[2] ?? 'overview'} />
		) : (
			<LiveServers />
		);
	if (parts[0] === 'containers' && ['images', 'volumes', 'networks'].includes(parts[1] ?? ''))
		return <DockerInventory kind={parts[1] as 'images' | 'volumes' | 'networks'} />;
	if (parts[0] === 'containers')
		return parts[1] === 'new' ? (
			<DeployContainer />
		) : parts[1] ? (
			<LiveContainerPage encoded={parts[1]} tab={parts[2] ?? 'overview'} />
		) : (
			<ManagedContainerList />
		);
	if (parts[0] === 'backups')
		return (
			<BackupHosting
				section={parts[1]}
				backupId={
					parts[1] &&
					![
						'storage',
						'schedules',
						'new',
						'history',
						'verification',
						'settings',
					].includes(parts[1])
						? parts[1]
						: undefined
				}
			/>
		);
	if (['websites', 'databases'].includes(parts[0] ?? '') && parts[2] === 'backups')
		return <BackupHosting resourceId={parts[1]} />;
	if (parts[0] === 'websites')
		return parts[1] === 'new' ? (
			<CreateHostedWebsite />
		) : parts[1] ? (
			<HostedWebsite id={parts[1]} tab={parts[2] ?? 'overview'} />
		) : (
			<HostedWebsites />
		);
	if (parts[0] === 'databases')
		return (
			<DatabaseHosting
				instances={parts[1] === 'instances'}
				instanceId={parts[1] === 'instances' && parts[2] !== 'new' ? parts[2] : undefined}
				databaseId={parts[1] !== 'instances' && parts[1] !== 'new' ? parts[1] : undefined}
				create={
					parts[1] === 'new'
						? 'database'
						: parts[1] === 'instances' && parts[2] === 'new'
							? 'instance'
							: undefined
				}
			/>
		);
	if (parts[0] === 'activity') return <LiveAudit />;
	if (parts[0] === 'settings') return <LiveSettings />;
	return children;
}
export function LiveDashboard() {
	const query = useOverview();
	const rows = query.data?.servers ?? [];
	return (
		<>
			<PageHeader
				title="Overview"
				description="Actual host monitoring and Docker discovery."
			/>
			<State query={query} />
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
									success {row.server.lastConnectedAt ?? 'never'}
								</p>
							)}
							<Metrics metrics={row.metrics} />
							{row.metrics && (
								<p className="text-xs text-muted-foreground">
									Measured {new Date(row.metrics.timestamp).toLocaleString()}
									{Date.now() - row.metrics.timestamp > 60000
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
function LiveServers() {
	const query = useOverview();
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
			{query.data && (
				<DataTable
					rows={query.data.servers.map((row) => ({
						...row.server,
						docker: row.docker.state,
					}))}
					columns={[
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
							value: (row) => row.lastConnectedAt ?? 'Never',
						},
					]}
				/>
			)}
		</>
	);
}
function RegisterServer() {
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['preferences'],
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
				<Card>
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
							unwrap(await registerServer({ data: values }));
							await client.invalidateQueries({ queryKey: keys.overview });
							window.location.assign('/servers');
						}}
					/>
				</Card>
			)}
		</>
	);
}
function LiveServer({ id, tab }: { id: string; tab: string }) {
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
							{data.server.lastConnectedAt ?? 'Never'}
						</p>
					)}
					{tab === 'settings' ? (
						<Card title="Connection configuration">
							<p>{data.server.hostname}</p>
							<p className="text-sm text-muted-foreground">
								Connection credentials and transport settings are managed by the
								operator’s enrollment configuration.
							</p>
						</Card>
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
function LiveContainerPage({ encoded, tab }: { encoded: string; tab: string }) {
	const [serverId = '', id = ''] = encoded.split('~');
	const provider = containerProvider('live', serverId);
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
function LiveAudit() {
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
function LiveSettings() {
	const { user } = useRuntime();
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['preferences'],
		queryFn: async () => unwrap(await getPreferences()),
	});
	return (
		<>
			<PageHeader
				title="Application settings"
				description="Persistent control-plane configuration."
			/>
			{query.data && (
				<Card>
					<FieldsForm
						successMessage="Settings saved."
						initial={{ appName: query.data.appName }}
						fields={[{ name: 'appName', label: 'Application name', required: true }]}
						onSave={async (values) => {
							unwrap(
								await updatePreferences({
									data: { appName: values.appName ?? 'SysCraft' },
								}),
							);
							await client.invalidateQueries({ queryKey: ['preferences'] });
						}}
					/>
				</Card>
			)}
			<Card title="Appearance">
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div>
						<h3 className="text-sm font-medium">Theme</h3>
						<p className="text-sm text-muted-foreground mt-1">
							Choose light, dark or system. Saved on this device.
						</p>
					</div>
					<ThemeSelect />
				</div>
			</Card>
			<Card title="Administrator">
				<p>
					{user?.name} · {user?.email}
				</p>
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
			<GithubSettings />
			{query.error && <p role="alert">Settings are unavailable.</p>}
		</>
	);
}
