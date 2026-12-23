import { useQuery } from '@tanstack/react-query';
import { Card, DataTable, Metric, PageHeader, Tabs } from '@/components/shared/ui';
import { unwrap } from '@/lib/providers';
import {
	getSecurityAnalytics,
	getSecurityHistory,
	getSecurityOverview,
} from '@/lib/security.functions';
import * as m from '@/paraglide/messages';
import { SecurityControls } from './security-controls';
import { SecurityPolicyEditor } from './security-policy';

function appsecStatusLabel(status: string): string {
	switch (status) {
		case 'disabled':
			return m.sec_appsec_disabled();
		case 'unknown':
		case 'unavailable':
			return m.sec_appsec_obs_unavailable();
		case 'connectivity_unverified':
			return m.sec_appsec_not_verified();
		case 'configuration_drift':
			return m.sec_appsec_config_drift();
		case 'listening':
			return m.sec_appsec_listening();
		case 'not_listening':
			return m.sec_appsec_not_listening();
		default:
			return m.sec_appsec_obs_unavailable();
	}
}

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
			<PageHeader title={m.sec_title()} description={m.sec_desc()} />
			<Tabs
				active={tab === 'overview' ? '/security' : `/security/${tab}`}
				items={[
					{ label: m.sec_tab_overview(), href: '/security' },
					{ label: m.sec_tab_decisions(), href: '/security/decisions' },
					{ label: m.sec_tab_allowlists(), href: '/security/allowlists' },
					{ label: m.sec_tab_policies(), href: '/security/policies' },
					{ label: m.sec_tab_appsec(), href: '/security/appsec' },
					{ label: m.sec_tab_servers(), href: '/security/servers' },
					{ label: m.sec_tab_alerts(), href: '/security/alerts' },
					{ label: m.sec_tab_activity(), href: '/security/activity' },
					{ label: m.sec_tab_settings(), href: '/security/settings' },
				]}
			/>
			{query.isPending ? (
				<Card>{m.sec_checking_servers()}</Card>
			) : query.isError ? (
				<Card>{m.sec_obs_unavailable()}</Card>
			) : null}
			{tab === 'overview' ? (
				<div className="my-5 grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
					<Metric
						label={m.sec_metric_lapi()}
						value={
							query.isPending || query.isError
								? m.common_unavailable()
								: rows.filter((server) => server.managed?.lapi).length
						}
						detail={m.sec_metric_lapi_detail()}
					/>
					<Metric
						label={m.sec_metric_routes()}
						value={
							query.isPending || query.isError
								? m.common_unavailable()
								: rows.reduce(
										(total, server) =>
											total +
											(server.managed?.health?.routes.filter(
												(route) => route.state === 'attached',
											).length ?? 0),
										0,
									)
						}
						detail={m.sec_metric_routes_detail()}
					/>
					<Metric
						label={m.sec_metric_decisions()}
						value={
							query.isPending || query.isError
								? m.common_unavailable()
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
						detail={m.sec_metric_decisions_detail()}
					/>
					<Metric
						label={m.sec_metric_drift()}
						value={
							query.isPending || query.isError
								? m.common_unavailable()
								: rows.reduce(
										(total, server) =>
											total +
											(server.managed?.health?.routes.filter(
												(route) => route.state === 'drift',
											).length ?? 0),
										0,
									)
						}
						detail={m.sec_metric_drift_detail()}
					/>
				</div>
			) : null}
			{tab === 'overview' || tab === 'servers' ? (
				<Card title={m.sec_server_obs_title()}>
					<DataTable
						columns={[
							{
								key: 'server',
								label: m.proxy_col_server(),
								value: (row) => row.server,
							},
							{
								key: 'acquisition',
								label: m.sec_col_acquisition(),
								value: (row) => row.acquisition,
							},
							{
								key: 'processing',
								label: m.sec_col_processing(),
								value: (row) => row.processing,
							},
							{
								key: 'discovery',
								label: m.sec_col_discovery(),
								value: (row) => row.discovery,
							},
							{
								key: 'lapi',
								label: m.sec_col_lapi(),
								value: (row) => row.lapi,
							},
							{
								key: 'enforcement',
								label: m.sec_col_enforcement(),
								value: (row) => row.enforcement,
							},
						]}
						rows={rows.map((row) => ({
							id: row.serverId,
							server: row.name,
							acquisition: row.managed?.health?.acquisition ?? m.proxy_unknown(),
							processing: row.managed?.health?.processing ?? m.proxy_unknown(),
							discovery: row.observation?.discovery ?? m.common_unavailable(),
							lapi: row.managed?.lapi
								? m.sec_lapi_reachable()
								: (row.observation?.lapi ?? m.common_unavailable()),
							enforcement:
								row.managed?.health?.middleware === 'loaded'
									? m.sec_middleware_loaded({
											config: row.managed.health.configuration,
										})
									: (row.managed?.health?.middleware ?? m.sec_not_verified()),
						}))}
					/>
					<p className="mt-4 text-sm text-muted-foreground">{m.sec_server_obs_note()}</p>
				</Card>
			) : null}
			{tab === 'policies' ? <SecurityPolicyEditor /> : null}
			{tab === 'allowlists' ? (
				<>
					<Card title={m.sec_allowlists_title()}>
						<DataTable
							searchLabel={m.sec_allowlists_search()}
							columns={[
								{
									key: 'server',
									label: m.proxy_col_server(),
									value: (row) => row.server,
								},
								{
									key: 'layer',
									label: m.sec_col_purpose(),
									value: (row) => row.layer,
								},
								{
									key: 'networks',
									label: m.sec_col_networks(),
									value: (row) => row.networks,
								},
							]}
							rows={rows.flatMap((server) => {
								const policy = server.managed?.configuration?.policy;
								if (!policy) return [];
								return (
									[
										[m.sec_layer_trusted(), policy.trustedProxyNetworks],
										[m.sec_layer_detection(), policy.detectionAllowlist],
										[m.sec_layer_bypass(), policy.remediationExclusions],
										[m.sec_layer_admin(), policy.administrationNetworks],
										[m.sec_layer_route(), policy.routeAllowlist],
									] as const
								).map(([layer, networks]) => ({
									id: `${server.serverId}:${layer}`,
									server: server.name,
									layer,
									networks: networks.join(', ') || m.sec_no_entries(),
								}));
							})}
						/>
						<p className="mt-4 text-sm text-muted-foreground">
							{m.sec_allowlists_note()}
						</p>
					</Card>
					<SecurityPolicyEditor />
				</>
			) : null}
			{tab === 'appsec' ? (
				<>
					<Card title={m.sec_appsec_title()}>
						<DataTable
							columns={[
								{
									key: 'server',
									label: m.proxy_col_server(),
									value: (row) => row.server,
								},
								{
									key: 'mode',
									label: m.sec_col_appsec_mode(),
									value: (row) => row.mode,
								},
								{
									key: 'failure',
									label: m.sec_col_failure(),
									value: (row) => row.failure,
								},
								{
									key: 'status',
									label: m.sec_col_listener(),
									value: (row) => row.status,
								},
								{
									key: 'routes',
									label: m.sec_col_attached_routes(),
									value: (row) => row.routes,
								},
								{
									key: 'processed',
									label: m.sec_col_processed(),
									value: (row) => row.processed,
								},
								{
									key: 'blocked',
									label: m.sec_col_blocked(),
									value: (row) => row.blocked,
								},
							]}
							rows={rows.map((server) => ({
								id: server.serverId,
								server: server.name,
								mode:
									server.managed?.configuration?.policy.appsec ??
									m.sec_not_configured(),
								failure:
									server.managed?.configuration?.policy.failurePolicy ??
									m.sec_not_configured(),
								status: appsecStatusLabel(
									server.managed?.health?.appsec ?? 'unknown',
								),
								processed:
									server.managed?.health?.metrics?.appsec_processed ??
									m.proxy_unknown(),
								blocked:
									server.managed?.health?.metrics?.appsec_blocked ??
									m.proxy_unknown(),
								routes:
									server.managed?.health?.routes.filter(
										(route) => route.state === 'attached',
									).length ?? m.proxy_unknown(),
							}))}
						/>
						<p className="mt-4 text-sm text-muted-foreground">{m.sec_appsec_note()}</p>
					</Card>
					<SecurityPolicyEditor />
				</>
			) : null}
			{tab === 'decisions' ? (
				<Card title={m.sec_observed_decisions_title()}>
					<DataTable
						columns={[
							{
								key: 'server',
								label: m.proxy_col_server(),
								value: (row) => row.server,
							},
							{
								key: 'value',
								label: m.sec_decisions_col_target(),
								value: (row) => row.value,
							},
							{ key: 'type', label: m.sec_col_type(), value: (row) => row.type },
							{
								key: 'origin',
								label: m.sec_col_origin(),
								value: (row) => row.origin,
							},
							{
								key: 'scenario',
								label: m.sec_col_scenario(),
								value: (row) => row.scenario,
							},
							{
								key: 'duration',
								label: m.sec_col_duration(),
								value: (row) => row.duration,
							},
							{
								key: 'mode',
								label: m.sec_col_mode(),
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
									mode: d.simulated
										? m.sec_mode_observe()
										: m.sec_mode_standard(),
								}),
							),
						)}
					/>
					<p className="mt-4 text-sm text-muted-foreground">{m.sec_decisions_note()}</p>
				</Card>
			) : null}
			{tab === 'settings' ? <SecurityControls /> : null}
			{tab === 'settings' ? (
				<Card title={m.sec_external_title()}>
					<p>{m.sec_external_desc()}</p>
				</Card>
			) : null}
			{tab === 'activity' ? (
				<div className="my-5 grid gap-5 lg:grid-cols-2">
					<Card title={m.sec_analytics_daily_title()}>
						{analytics.isError ? <p role="alert">{m.sec_analytics_error()}</p> : null}
						<DataTable
							rows={analytics.data?.daily ?? []}
							columns={[
								{ key: 'day', label: m.sec_col_day(), value: (row) => row.id },
								{
									key: 'detections',
									label: m.sec_col_detections(),
									value: (row) => row.detections,
								},
							]}
						/>
					</Card>
					<Card title={m.sec_analytics_scenarios_title()}>
						<DataTable
							rows={analytics.data?.scenarios ?? []}
							columns={[
								{
									key: 'scenario',
									label: m.sec_col_scenario(),
									value: (row) => row.id,
								},
								{
									key: 'detections',
									label: m.sec_col_detections(),
									value: (row) => row.detections,
								},
							]}
						/>
						<p className="mt-4 text-sm text-muted-foreground">
							{m.sec_analytics_note()}
						</p>
					</Card>
				</div>
			) : null}
			{tab === 'activity' ? (
				<Card title={m.sec_history_title()}>
					{history.isError ? <p role="alert">{m.sec_history_error()}</p> : null}
					{rows.some((server) => server.managed && !server.historyStored) ? (
						<p role="alert">{m.sec_history_partial_error()}</p>
					) : null}
					<DataTable
						rows={history.data ?? []}
						searchLabel={m.sec_history_search()}
						columns={[
							{
								key: 'time',
								label: m.sec_col_timestamp(),
								value: (row) => new Date(row.occurredAt).toISOString(),
							},
							{
								key: 'server',
								label: m.proxy_col_server(),
								value: (row) => row.server,
							},
							{
								key: 'kind',
								label: m.sec_notif_col_category(),
								value: (row) => row.kind,
							},
							{
								key: 'scenario',
								label: m.sec_col_scenario(),
								value: (row) => row.scenario,
							},
							{
								key: 'source',
								label: m.sec_col_source(),
								value: (row) => row.source,
							},
							{
								key: 'decisions',
								label: m.sec_col_decisions_capture(),
								value: (row) => row.decisionCount,
							},
						]}
					/>
					<p className="mt-4 text-sm text-muted-foreground">{m.sec_history_note()}</p>
				</Card>
			) : null}
			{tab === 'alerts' ? (
				<Card title={m.sec_alerts_title()}>
					<DataTable
						searchLabel={m.sec_alerts_search()}
						empty={m.sec_alerts_empty()}
						columns={[
							{
								key: 'timestamp',
								label: m.sec_col_timestamp(),
								value: (row) => row.timestamp,
							},
							{
								key: 'server',
								label: m.proxy_col_server(),
								value: (row) => row.server,
							},
							{
								key: 'scenario',
								label: m.sec_col_scenario(),
								value: (row) => row.scenario,
							},
							{
								key: 'source',
								label: m.sec_col_source(),
								value: (row) => row.source,
							},
							{
								key: 'decisions',
								label: m.sec_col_associated_decisions(),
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
					<p className="mt-4 text-sm text-muted-foreground">{m.sec_alerts_note()}</p>
				</Card>
			) : null}
		</>
	);
}
