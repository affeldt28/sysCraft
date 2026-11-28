import type { AgentConnection } from '@syscraft/api-contract';
import { useState } from 'react';
import { MetricsChart } from '@/components/shared/charts';
import { Badge, Card, DataTable, Metric, NavLink, PageHeader, Usage } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import {
	ArrowUpRight,
	Box,
	Database,
	Globe,
	Plus,
	RefreshCw,
	Server,
	ShieldCheck,
} from '@/components/ui/icons';
import { getAgentStatus } from '@/lib/agent.functions';
import { useMock } from '@/lib/mock/context';
import { Timeline } from './resources';
export function Dashboard() {
	const { state, service } = useMock();
	const [live, setLive] = useState<AgentConnection | null>(null);
	const [checking, setChecking] = useState(false);
	const websites = service.list('websites');
	const servers = service.list('servers');
	async function checkAgent() {
		setChecking(true);
		try {
			setLive(await getAgentStatus());
		} catch {
			setLive({ state: 'Unavailable' });
		} finally {
			setChecking(false);
		}
	}
	const metrics = [
		{
			label: 'Total websites',
			value: websites.length,
			detail: `${websites.filter((r) => r.status === 'Running').length} running · across your workspace`,
			icon: Globe,
		},
		{
			label: 'Running containers',
			value: service.list('containers').filter((r) => r.status === 'Running').length,
			detail: `${service.list('containers').length} containers in total`,
			icon: Box,
		},
		{
			label: 'Connected servers',
			value: servers.filter((r) => r.status === 'Connected').length,
			detail: `${servers.filter((r) => r.status !== 'Connected').length} requires attention`,
			icon: Server,
		},
		{
			label: 'Active databases',
			value: service
				.list('databases')
				.filter((r) => ['Running', 'Connected'].includes(r.status)).length,
			detail: 'MariaDB & PostgreSQL',
			icon: Database,
		},
	];
	return (
		<>
			<PageHeader title="Overview" description="Everything you host, in one place.">
				<Badge
					status={
						servers.some((server) => server.status === 'Unavailable')
							? 'Needs attention'
							: 'Healthy'
					}
				/>
				<Button asChild>
					<NavLink href="/websites/new">
						<Plus size={14} />
						Create website
					</NavLink>
				</Button>
			</PageHeader>
			<div className="grid grid-cols-2 xl:grid-cols-4 gap-5 mb-5">
				{metrics.map((m) => (
					<Metric key={m.label} {...m} icon={<m.icon size={16} />} />
				))}
			</div>
			<div className="grid items-start gap-5 min-[68.8125rem]:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
				<div className="min-w-0">
					<MetricsChart />
					<div className="grid grid-cols-3 gap-3 mt-4 mb-6">
						{[
							[
								'CPU utilization',
								Math.round(
									servers.reduce((s, r) => s + r.cpu, 0) /
										Math.max(servers.length, 1),
								),
							],
							[
								'Memory utilization',
								Math.round(
									servers.reduce((s, r) => s + r.memory, 0) /
										Math.max(servers.length, 1),
								),
							],
							[
								'Disk usage',
								Math.round(
									servers.reduce((s, r) => s + r.disk, 0) /
										Math.max(servers.length, 1),
								),
							],
						].map(([label, value]) => (
							<div key={label} className="min-w-0 rounded-lg border bg-card p-5 !p-4">
								<p className="text-xs text-muted-foreground mb-3">{label}</p>
								<Usage value={Number(value)} />
							</div>
						))}
					</div>
				</div>
				<Card title="Service health" description="Infrastructure status">
					<div className="space-y-5 mt-2">
						{servers.map((server) => (
							<NavLink
								key={server.id}
								href={`/servers/${server.id}`}
								className="flex items-center justify-between gap-3"
							>
								<div className="flex items-center gap-2">
									<span className="flex size-[30px] items-center justify-center rounded-md border bg-card text-muted-foreground">
										<Server size={14} />
									</span>
									<div>
										<p className="text-xs font-medium">{server.name}</p>
										<p className="text-xs text-muted-foreground mt-1">
											{server.config.address}
										</p>
									</div>
								</div>
								<Badge status={server.status} />
							</NavLink>
						))}
					</div>
					<div className="border-t mt-6 pt-5 flex justify-between text-xs">
						<span className="flex items-center gap-2">
							<ShieldCheck size={14} />
							Security
						</span>
						<NavLink href="/security" className="text-accent-text">
							{state.decisions.length} security decisions
						</NavLink>
					</div>
					<div className="border-t mt-4 pt-5">
						<div className="flex justify-between items-center">
							<h3 className="text-xs font-medium">Optional live agent</h3>
							<Button
								size="icon"
								variant="outline"
								onClick={checkAgent}
								disabled={checking}
								aria-label="Check live agent status"
							>
								<RefreshCw size={12} className={checking ? 'animate-spin' : ''} />
							</Button>
						</div>
						<p role="status" className="mt-2 text-xs text-muted-foreground">
							{checking ? 'Checking…' : (live?.state ?? 'Not checked')}
						</p>
					</div>
				</Card>
			</div>
			<div className="mt-2 mb-[15px] flex items-center justify-between [&_h2]:text-2xl [&>a]:inline-flex [&>a]:items-center [&>a]:gap-1.25 [&>a]:text-xs [&>a]:text-muted-foreground">
				<h2>Websites</h2>
				<NavLink href="/websites">
					View all websites
					<ArrowUpRight size={13} />
				</NavLink>
			</div>
			<DataTable
				rows={websites.slice(0, 4)}
				searchLabel="Find a website…"
				columns={[
					{
						key: 'name',
						label: 'Website',
						value: (r) => r.name,
						render: (r) => (
							<NavLink href={`/websites/${r.id}`} className="flex gap-3 items-center">
								<span className="flex size-[30px] items-center justify-center rounded-md border bg-card text-muted-foreground">
									<Globe size={14} />
								</span>
								<span>
									{r.name}
									<span className="block text-xs text-muted-foreground mt-1 font-normal">
										{r.config.domain}
									</span>
								</span>
							</NavLink>
						),
					},
					{ key: 'runtime', label: 'Runtime', value: (r) => r.config.runtime ?? '' },
					{
						key: 'status',
						label: 'Status',
						value: (r) => r.status,
						render: (r) => <Badge status={r.status} />,
					},
					{
						key: 'server',
						label: 'Server',
						value: (r) => service.serverName(r.serverId),
					},
					{
						key: 'cpu',
						label: 'CPU',
						value: (r) => r.cpu,
						render: (r) => <Usage value={r.cpu} />,
					},
				]}
				empty="No websites yet. Create your first website."
			/>
			<div className="grid items-start gap-5 min-[68.8125rem]:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] mt-6">
				<Card title="Recent activity">
					<Timeline />
					<NavLink
						href="/activity"
						className="text-xs text-muted-foreground inline-flex mt-5 items-center gap-1"
					>
						View all activity
						<ArrowUpRight size={12} />
					</NavLink>
				</Card>
				<Card title="Quick actions" description="Build something new in your workspace.">
					<div className="grid grid-cols-2 gap-3 mt-4">
						{[
							{ label: 'Create website', href: '/websites/new', icon: Globe },
							{ label: 'Deploy container', href: '/containers/new', icon: Box },
							{ label: 'Add server', href: '/servers/new', icon: Server },
							{ label: 'Create database', href: '/databases/new', icon: Database },
						].map((action) => (
							<NavLink
								href={action.href}
								key={action.href}
								className="flex flex-wrap items-center gap-3 rounded-md border px-3 py-[15px] text-muted-foreground hover:bg-muted hover:text-foreground [&>span]:min-w-[75px] [&>span]:flex-1 [&>span]:text-xs [&>span]:text-foreground"
							>
								<action.icon size={17} />
								<span>{action.label}</span>
								<Plus size={12} />
							</NavLink>
						))}
					</div>
				</Card>
			</div>
		</>
	);
}
