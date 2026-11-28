import { useQuery } from '@tanstack/react-query';
import { Card, DataTable, Metric, PageHeader, Tabs } from '@/components/shared/ui';
import { unwrap } from '@/lib/providers';
import {
	getSecurityAnalytics,
	getSecurityHistory,
	getSecurityOverview,
} from '@/lib/security.functions';
import { SecurityControls } from './security-controls';
import { SecurityPolicyEditor } from './security-policy';

const appsecStatusLabels: Record<string, string> = {
	disabled: 'Disabled',
	unknown: 'Observation unavailable',
	connectivity_unverified: 'Not verified by this agent',
	unavailable: 'Observation unavailable',
	configuration_drift: 'Inspection configuration changed',
	listening: 'Listening locally',
	not_listening: 'Inspection listener unavailable',
};

export function LiveSecurity({ tab = 'overview' }: { tab?: string }) {
	const query = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
		refetchInterval: 30000,
	});
	const history = useQuery({
		queryKey: ['security-history'],
		queryFn: async () => unwrap(await getSecurityHistory()),
		enabled: tab === 'activity',
		refetchInterval: 30000,
	});
	const analytics = useQuery({
		queryKey: ['security-analytics'],
		queryFn: async () => unwrap(await getSecurityAnalytics()),
		enabled: tab === 'activity',
		refetchInterval: 60000,
	});
	const rows = query.data ?? [];
	return (
		<>
			<PageHeader
				title="Security"
				description="Manage CrowdSec, review native detections, and configure centralized route protection."
			/>
			<Tabs
				active={tab === 'overview' ? '/security' : `/security/${tab}`}
				items={[
					{ label: 'Overview', href: '/security' },
					{ label: 'Decisions', href: '/security/decisions' },
					{ label: 'Allowlists', href: '/security/allowlists' },
					{ label: 'Policies', href: '/security/policies' },
					{ label: 'AppSec', href: '/security/appsec' },
					{ label: 'Servers', href: '/security/servers' },
					{ label: 'Alerts', href: '/security/alerts' },
					{ label: 'Activity', href: '/security/activity' },
					{ label: 'Settings', href: '/security/settings' },
				]}
			/>
			{query.isPending ? (
				<Card>Checking registered servers…</Card>
			) : query.isError ? (
				<Card>Security observations are unavailable.</Card>
			) : null}
			{tab === 'overview' ? (
				<div className="my-5 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
					<Metric
						label="Managed LAPI connections"
						value={
							query.isPending || query.isError
								? 'Unavailable'
								: rows.filter((server) => server.managed?.lapi).length
						}
						detail="Latest successful reads"
					/>
					<Metric
						label="Attached website routes"
						value={
							query.isPending || query.isError
								? 'Unavailable'
								: rows.reduce(
										(total, server) =>
											total +
											(server.managed?.health?.routes.filter(
												(route) => route.state === 'attached',
											).length ?? 0),
										0,
									)
						}
						detail="Configuration evidence"
					/>
					<Metric
						label="Active decisions"
						value={
							query.isPending || query.isError
								? 'Unavailable'
								: rows.reduce(
										(total, server) =>
											total +
											(
												server.managed?.decisions ??
												server.observation?.decisions ??
												[]
											).length,
										0,
									)
						}
						detail="From available server observations"
					/>
					<Metric
						label="Route assignment drift"
						value={
							query.isPending || query.isError
								? 'Unavailable'
								: rows.reduce(
										(total, server) =>
											total +
											(server.managed?.health?.routes.filter(
												(route) => route.state === 'drift',
											).length ?? 0),
										0,
									)
						}
						detail="Unknown routes are not counted"
					/>
				</div>
			) : null}
			{tab === 'overview' || tab === 'servers' ? (
				<Card title="Server observations">
					<DataTable
						columns={[
							{ key: 'server', label: 'Server', value: (row) => row.server },
							{
								key: 'acquisition',
								label: 'Log acquisition',
								value: (row) => row.acquisition,
							},
							{ key: 'processing', label: 'Parsing', value: (row) => row.processing },
							{
								key: 'discovery',
								label: 'Docker discovery',
								value: (row) => row.discovery,
							},
							{
								key: 'lapi',
								label: 'LAPI decision access',
								value: (row) => row.lapi,
							},
							{
								key: 'enforcement',
								label: 'Enforcement',
								value: (row) => row.enforcement,
							},
						]}
						rows={rows.map((row) => ({
							id: row.serverId,
							server: row.name,
							acquisition: row.managed?.health?.acquisition ?? 'Unknown',
							processing: row.managed?.health?.processing ?? 'Unknown',
							discovery: row.observation?.discovery ?? 'Unavailable',
							lapi: row.managed?.lapi
								? 'Managed LAPI reachable'
								: (row.observation?.lapi ?? 'Unavailable'),
							enforcement:
								row.managed?.health?.middleware === 'loaded'
									? `Middleware loaded · configuration ${row.managed.health.configuration}`
									: (row.managed?.health?.middleware ?? 'Not verified'),
						}))}
					/>
					<p className="mt-4 text-sm text-muted-foreground">
						A reachable LAPI does not prove log processing, blocking, or AppSec health.
						Discovered containers remain externally managed and read-only. Host-based
						installations are not discovered yet.
					</p>
				</Card>
			) : null}
			{tab === 'policies' ? <SecurityPolicyEditor /> : null}
			{tab === 'allowlists' ? (
				<>
					<Card title="Network control layers">
						<DataTable
							searchLabel="Search network controls"
							columns={[
								{ key: 'server', label: 'Server', value: (row) => row.server },
								{ key: 'layer', label: 'Purpose', value: (row) => row.layer },
								{
									key: 'networks',
									label: 'IP / CIDR entries',
									value: (row) => row.networks,
								},
							]}
							rows={rows.flatMap((server) => {
								const policy = server.managed?.configuration?.policy;
								if (!policy) return [];
								return (
									[
										['Trusted forwarding proxies', policy.trustedProxyNetworks],
										['Detection exceptions', policy.detectionAllowlist],
										['IP and AppSec bypass', policy.remediationExclusions],
										[
											'Protected administrator networks',
											policy.administrationNetworks,
										],
										['Route access restriction', policy.routeAllowlist],
									] as const
								).map(([layer, networks]) => ({
									id: `${server.serverId}:${layer}`,
									server: server.name,
									layer,
									networks: networks.join(', ') || 'No entries',
								}));
							})}
						/>
						<p className="mt-4 text-sm text-muted-foreground">
							These layers have different effects. Detection exceptions do not remove
							active decisions. Remediation exclusions bypass both IP bans and AppSec.
							Route restrictions deny every source outside the listed networks. Review
							changes in the policy editor.
						</p>
					</Card>
					<SecurityPolicyEditor />
				</>
			) : null}
			{tab === 'appsec' ? (
				<>
					<Card title="AppSec configuration and observations">
						<DataTable
							columns={[
								{ key: 'server', label: 'Server', value: (row) => row.server },
								{ key: 'mode', label: 'Desired mode', value: (row) => row.mode },
								{
									key: 'failure',
									label: 'Failure behavior',
									value: (row) => row.failure,
								},
								{
									key: 'status',
									label: 'Local inspection listener',
									value: (row) => row.status,
								},
								{
									key: 'routes',
									label: 'Attached routes',
									value: (row) => row.routes,
								},
								{
									key: 'processed',
									label: 'Inspected since engine metrics reset',
									value: (row) => row.processed,
								},
								{
									key: 'blocked',
									label: 'AppSec rejections since reset',
									value: (row) => row.blocked,
								},
							]}
							rows={rows.map((server) => ({
								id: server.serverId,
								server: server.name,
								mode:
									server.managed?.configuration?.policy.appsec ??
									'Not configured',
								failure:
									server.managed?.configuration?.policy.failurePolicy ??
									'Not configured',
								status:
									appsecStatusLabels[
										server.managed?.health?.appsec ?? 'unknown'
									] ?? 'Observation unavailable',
								processed:
									server.managed?.health?.metrics?.appsec_processed ?? 'Unknown',
								blocked:
									server.managed?.health?.metrics?.appsec_blocked ?? 'Unknown',
								routes:
									server.managed?.health?.routes.filter(
										(route) => route.state === 'attached',
									).length ?? 'Unknown',
							}))}
						/>
						<p className="mt-4 text-sm text-muted-foreground">
							Listening locally does not verify the connection from Traefik or working
							request inspection. Disabled and blocking are supported. Native AppSec
							alerts appear under Alerts; detections are separate from enforced
							request counts. For false positives, review the server policy and
							application workflow before changing shared protection.
						</p>
					</Card>
					<SecurityPolicyEditor />
				</>
			) : null}
			{tab === 'decisions' ? (
				<Card title="Observed CrowdSec decisions">
					<DataTable
						columns={[
							{ key: 'server', label: 'Server', value: (row) => row.server },
							{ key: 'value', label: 'Target', value: (row) => row.value },
							{ key: 'type', label: 'Type', value: (row) => row.type },
							{ key: 'origin', label: 'Origin', value: (row) => row.origin },
							{ key: 'scenario', label: 'Scenario', value: (row) => row.scenario },
							{
								key: 'duration',
								label: 'Remaining duration',
								value: (row) => row.duration,
							},
							{
								key: 'mode',
								label: 'Decision mode',
								value: (row) => row.mode,
							},
						]}
						rows={rows.flatMap((row) =>
							(row.managed?.decisions ?? row.observation?.decisions ?? []).map(
								(d) => ({
									id: `${row.serverId}:${d.id}`,
									server: row.name,
									value: d.value,
									type: d.type,
									origin: d.origin,
									scenario: d.scenario,
									duration: d.duration,
									mode: d.simulated ? 'Observe only' : 'Standard',
								}),
							),
						)}
					/>
					<p className="mt-4 text-sm text-muted-foreground">
						Decision counts do not measure blocked HTTP requests. Unavailable servers
						have no current observation.
					</p>
				</Card>
			) : null}
			{tab === 'settings' ? <SecurityControls /> : null}
			{tab === 'settings' ? (
				<Card title="External read-only integration">
					<p>
						Agent administrators can configure a private LAPI origin and a dedicated
						decision-reader bouncer key. Credentials remain on the agent. Managed
						installations use the controls above for policy changes and manual blocks.
						External installations remain read-only.
					</p>
				</Card>
			) : null}
			{tab === 'activity' ? (
				<div className="my-5 grid gap-5 lg:grid-cols-2">
					<Card title="Captured detections by day (UTC)">
						{analytics.isError ? (
							<p role="alert">Detection analytics unavailable.</p>
						) : null}
						<DataTable
							rows={analytics.data?.daily ?? []}
							columns={[
								{ key: 'day', label: 'Day', value: (row) => row.id },
								{
									key: 'detections',
									label: 'Detections',
									value: (row) => row.detections,
								},
							]}
						/>
					</Card>
					<Card title="Most frequent captured scenarios">
						<DataTable
							rows={analytics.data?.scenarios ?? []}
							columns={[
								{ key: 'scenario', label: 'Scenario', value: (row) => row.id },
								{
									key: 'detections',
									label: 'Detections',
									value: (row) => row.detections,
								},
							]}
						/>
						<p className="mt-4 text-sm text-muted-foreground">
							Counts cover retained, deduplicated snapshots. They are not total
							traffic or blocked-request counts.
						</p>
					</Card>
				</div>
			) : null}
			{tab === 'activity' ? (
				<Card title="Security event history">
					{history.isError ? (
						<p role="alert">Historical security data is unavailable.</p>
					) : null}
					{rows.some((server) => server.managed && !server.historyStored) ? (
						<p role="alert">Some current alerts could not be saved to history.</p>
					) : null}
					<DataTable
						rows={history.data ?? []}
						searchLabel="Search detection history"
						columns={[
							{
								key: 'time',
								label: 'Timestamp',
								value: (row) => new Date(row.occurredAt).toISOString(),
							},
							{ key: 'server', label: 'Server', value: (row) => row.server },
							{ key: 'kind', label: 'Category', value: (row) => row.kind },
							{ key: 'scenario', label: 'Scenario', value: (row) => row.scenario },
							{ key: 'source', label: 'Source', value: (row) => row.source },
							{
								key: 'decisions',
								label: 'Decisions at capture',
								value: (row) => row.decisionCount,
							},
						]}
					/>
					<p className="mt-4 text-sm text-muted-foreground">
						Latest 500 captured detections. Retained for 30 days with a maximum of
						10,000 events per server. Capture currently occurs during security
						synchronization; gaps while SysCraft is offline are possible. These are
						detections, not measured HTTP blocks.
					</p>
				</Card>
			) : null}
			{tab === 'alerts' ? (
				<Card title="Recent CrowdSec alerts">
					<DataTable
						searchLabel="Search alerts by server, scenario or source"
						empty="No alerts in the latest available observations."
						columns={[
							{ key: 'timestamp', label: 'Timestamp', value: (row) => row.timestamp },
							{ key: 'server', label: 'Server', value: (row) => row.server },
							{ key: 'scenario', label: 'Scenario', value: (row) => row.scenario },
							{ key: 'source', label: 'Source', value: (row) => row.source },
							{
								key: 'decisions',
								label: 'Associated decisions',
								value: (row) => row.decisions,
							},
						]}
						rows={rows.flatMap((server) =>
							(server.managed?.alerts ?? []).map((alert) => ({
								id: `${server.serverId}:${alert.id}`,
								timestamp: alert.created_at,
								server: server.name,
								scenario: alert.scenario,
								source: alert.source,
								decisions: alert.decisions.length,
							})),
						)}
					/>
					<p className="mt-4 text-sm text-muted-foreground">
						Latest 100 native alerts per reachable managed server. CrowdSec owns
						retention. A detection or associated decision does not prove an enforced
						HTTP block. Request bodies, cookies and raw event context are excluded.
					</p>
				</Card>
			) : null}
		</>
	);
}
