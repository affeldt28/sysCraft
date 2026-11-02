import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, DataTable } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { unwrap } from '@/lib/providers';
import { getSecurityHardening, getSecurityOverview } from '@/lib/security.functions';
export function SecurityHardening() {
	const servers = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
	});
	const [serverId, setServerId] = useState('');
	const [error, setError] = useState('');
	const assessment = useQuery({
		queryKey: ['security-hardening', serverId],
		queryFn: async () => unwrap(await getSecurityHardening({ data: serverId })),
		enabled: false,
	});
	return (
		<Card title="Container security review">
			<div className="flex gap-3">
				<SearchableSelect
					value={serverId}
					onChange={(e) => setServerId(e.target.value)}
					aria-label="Server"
				>
					<option value="">Choose a server</option>
					{(servers.data ?? []).map((s) => (
						<option key={s.serverId} value={s.serverId}>
							{s.name}
						</option>
					))}
				</SearchableSelect>
				<Button
					disabled={!serverId || assessment.isFetching}
					onClick={() =>
						void assessment
							.refetch()
							.then((r) =>
								setError(r.error ? 'Container assessment unavailable' : ''),
							)
					}
				>
					Review configuration
				</Button>
			</div>
			{error ? <p role="alert">{error}</p> : null}
			<p className="my-4 text-sm text-muted-foreground">
				Read-only findings. Changing runtime users, mounts or capabilities can affect
				applications and requires a planned redeployment. Docker access retains
				host-equivalent privileges.
			</p>
			{assessment.data?.truncated ? (
				<p>Only the first 100 containers were assessed.</p>
			) : null}
			<DataTable
				columns={[
					{ key: 'container', label: 'Container', value: (r) => r.container },
					{ key: 'severity', label: 'Severity', value: (r) => r.severity },
					{ key: 'message', label: 'Finding and remediation', value: (r) => r.message },
				]}
				rows={(assessment.data?.containers ?? []).flatMap((c) =>
					c.findings.map((f, i) => ({
						id: `${c.id}:${i}`,
						container: c.id.slice(0, 12),
						severity: f.severity,
						message: f.message,
					})),
				)}
			/>
		</Card>
	);
}
