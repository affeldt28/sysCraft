import { useQuery } from '@tanstack/react-query';
import { Card } from '@/components/shared/ui';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview } from '@/lib/security.functions';
import { SecurityPolicyEditor } from './security-policy';

export function WebsiteSecurity({ websiteId, serverId }: { websiteId: string; serverId: string }) {
	const query = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
		refetchInterval: 30000,
	});
	const server = query.data?.find((server) => server.serverId === serverId);
	const configuration = server?.managed?.configuration;
	const route = server?.managed?.health?.routes.find((route) => route.website_id === websiteId);
	return (
		<>
			<Card title="Centralized website protection">
				{query.isError ? <p role="alert">Security observation unavailable.</p> : null}
				<dl className="grid gap-3 sm:grid-cols-2">
					<div>
						<dt>Route assignment</dt>
						<dd>{route?.state ?? 'Unknown'}</dd>
					</div>
					<div>
						<dt>Shared policy</dt>
						<dd>{configuration?.policy.name ?? 'Not configured'}</dd>
					</div>
					<div>
						<dt>Middleware</dt>
						<dd>{server?.managed?.health?.middleware ?? 'Unknown'}</dd>
					</div>
					<div>
						<dt>AppSec</dt>
						<dd>
							{route?.state === 'attached'
								? (server?.managed?.health?.appsec ?? 'Unknown')
								: 'Not verified for this route'}
						</dd>
					</div>
				</dl>
				<p className="mt-4 text-sm text-muted-foreground">
					An attached middleware is configuration evidence, not a measured block count.
					CrowdSec alerts are server-wide and cannot reliably be attributed to this
					website. Review them under Security → Alerts.
				</p>
				<p className="mt-4 text-sm text-muted-foreground">
					Continue checking HTTPS, WordPress core, PHP, plugins and themes in the website
					controls. Centralized blocking does not replace updates, application
					authorization or backups.
				</p>
			</Card>
			<SecurityPolicyEditor websiteId={websiteId} />
		</>
	);
}
