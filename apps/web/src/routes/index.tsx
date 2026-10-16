import { createFileRoute, useRouter } from '@tanstack/react-router';
import { Activity, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { getAgentStatus } from '@/lib/agent.functions';

export const Route = createFileRoute('/')({ loader: () => getAgentStatus(), component: Dashboard });
function Dashboard() {
	const connection = Route.useLoaderData();
	const router = useRouter();
	const [refreshing, setRefreshing] = useState(false);
	async function refresh() {
		setRefreshing(true);
		try {
			await router.invalidate();
		} finally {
			setRefreshing(false);
		}
	}
	return (
		<>
			<p className="text-sm text-muted-foreground">Dashboard</p>
			<h1 className="mt-2 text-3xl font-semibold tracking-tight">Welcome to Ferrix</h1>
			<p className="mt-3 text-muted-foreground">
				Your lightweight server control panel. Start by connecting your local agent.
			</p>
			<section
				aria-labelledby="agent-heading"
				className="mt-10 rounded-xl border border-border bg-card p-6 shadow-sm"
			>
				<div className="flex items-center justify-between gap-4">
					<h2 id="agent-heading" className="flex items-center gap-2 font-semibold">
						<Activity size={18} />
						Agent connection
					</h2>
					<Button variant="outline" onClick={refresh} disabled={refreshing}>
						<RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
						Refresh
					</Button>
				</div>
				<p role="status" className="mt-6 flex items-center gap-2 text-sm">
					<span
						aria-hidden="true"
						className={`size-2 rounded-full ${connection.state === 'Connected' ? 'bg-emerald-500' : connection.state === 'Unauthorized' ? 'bg-amber-500' : 'bg-zinc-400'}`}
					/>
					{connection.state}
				</p>
				<p className="mt-2 text-sm text-muted-foreground">
					{connection.state === 'Connected'
						? `ferrix-agent · v${connection.agent.version} · API v1`
						: connection.state === 'Unauthorized'
							? 'The agent rejected the configured credentials.'
							: 'The agent is not reachable. Check that it is running, then refresh.'}
				</p>
			</section>
		</>
	);
}
