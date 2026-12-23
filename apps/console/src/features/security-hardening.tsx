import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, DataTable, translateStatus } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { unwrap } from '@/lib/providers';
import { getSecurityHardening, getSecurityOverview } from '@/lib/security.functions';
import * as m from '@/paraglide/messages';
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
		<Card title={m.sec_hardening_title()}>
			<div className="flex gap-3">
				<SearchableSelect
					value={serverId}
					onChange={(e) => setServerId(e.target.value)}
					aria-label={m.sec_hardening_server_aria()}
				>
					<option value="">{m.sec_hardening_choose_server()}</option>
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
							.then((r) => setError(r.error ? m.sec_hardening_unavailable() : ''))
					}
				>
					{m.sec_hardening_review_btn()}
				</Button>
			</div>
			{error ? <p role="alert">{error}</p> : null}
			<p className="my-4 text-sm text-muted-foreground">{m.sec_hardening_note()}</p>
			{assessment.data?.truncated ? <p>{m.sec_hardening_truncated()}</p> : null}
			<DataTable
				columns={[
					{
						key: 'container',
						label: m.sec_hardening_col_container(),
						value: (r) => r.container,
					},
					{
						key: 'severity',
						label: m.sec_hardening_col_severity(),
						value: (r) => translateStatus(r.severity),
					},
					{
						key: 'message',
						label: m.sec_hardening_col_finding(),
						value: (r) => r.message,
					},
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
