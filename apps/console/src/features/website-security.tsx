import { useQuery } from '@tanstack/react-query';
import { Card } from '@/components/shared/ui';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview } from '@/lib/security.functions';
import { m } from '@/paraglide/messages';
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
			<Card title={m.website_security_title()}>
				{query.isError ? <p role="alert">{m.website_security_unavailable()}</p> : null}
				<dl className="grid gap-3 sm:grid-cols-2">
					<div>
						<dt>{m.website_security_route()}</dt>
						<dd>{route?.state ?? m.status_unknown()}</dd>
					</div>
					<div>
						<dt>{m.website_security_policy()}</dt>
						<dd>{configuration?.policy.name ?? m.website_security_not_configured()}</dd>
					</div>
					<div>
						<dt>{m.website_security_middleware()}</dt>
						<dd>{server?.managed?.health?.middleware ?? m.status_unknown()}</dd>
					</div>
					<div>
						<dt>{m.nav_appsec()}</dt>
						<dd>
							{route?.state === 'attached'
								? (server?.managed?.health?.appsec ?? m.status_unknown())
								: m.website_security_appsec_unverified()}
						</dd>
					</div>
				</dl>
				<p className="mt-4 text-sm text-muted-foreground">{m.website_security_note_1()}</p>
				<p className="mt-4 text-sm text-muted-foreground">{m.website_security_note_2()}</p>
			</Card>
			<SecurityPolicyEditor websiteId={websiteId} />
		</>
	);
}
