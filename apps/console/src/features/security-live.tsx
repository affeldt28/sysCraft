import { useQuery } from '@tanstack/react-query';
import { Card, DataTable, PageHeader, Tabs } from '@/components/shared/ui';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview } from '@/lib/security.functions';
import { SecurityControls } from './security-controls';

export function LiveSecurity({ tab = 'overview' }: { tab?: string }) {
	const query = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
		refetchInterval: 30000,
	});
	const rows = query.data ?? [];
	return (
		<>
			<PageHeader
				title="Security"
				description="Read-only CrowdSec discovery and decision visibility. Enforcement and AppSec have not been configured by Ferrix."
			/>
			<Tabs
				active={tab === 'overview' ? '/security' : `/security/${tab}`}
				items={[
					{ label: 'Overview', href: '/security' },
					{ label: 'Decisions', href: '/security/decisions' },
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
				<Card title="Server observations">
					<DataTable
						columns={[
							{ key: 'server', label: 'Server', value: (row) => row.server },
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
							discovery: row.observation?.discovery ?? 'Unavailable',
							lapi: row.managed?.lapi
								? 'Managed LAPI reachable'
								: (row.observation?.lapi ?? 'Unavailable'),
							enforcement: 'Not verified',
						}))}
					/>
					<p className="mt-4 text-sm text-muted-foreground">
						A reachable LAPI does not prove log processing, blocking, or AppSec health.
						Discovered containers remain externally managed and read-only. Host-based
						installations are not discovered yet.
					</p>
				</Card>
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
								key: 'simulation',
								label: 'Simulation',
								value: (row) => row.simulation,
							},
						]}
						rows={rows.flatMap((row) =>
							(row.observation?.decisions ?? []).map((d) => ({
								id: `${row.serverId}:${d.id}`,
								server: row.name,
								value: d.value,
								type: d.type,
								origin: d.origin,
								scenario: d.scenario,
								duration: d.duration,
								simulation: d.simulated ? 'Yes' : 'No',
							})),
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
				<Card title="Read-only integration">
					<p>
						Agent administrators can configure a private LAPI origin and a dedicated
						decision-reader bouncer key. Credentials remain on the agent. Installation,
						policy changes, and manual blocks will become available in later Phase 9
						milestones.
					</p>
				</Card>
			) : null}
			{tab === 'activity' ? (
				<Card title="Security activity">
					<p>
						Historical CrowdSec alerts and enforcement events are not connected yet.
						This screen does not generate sample events.
					</p>
				</Card>
			) : null}
		</>
	);
}
