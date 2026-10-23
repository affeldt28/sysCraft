import type { SecurityCommand } from '@ferrix/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview, mutateSecurity } from '@/lib/security.functions';
import { OperationPanel } from './docker-management';
export function SecurityControls() {
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
	});
	const [error, setError] = useState('');
	const refresh = useCallback(() => {
		void client.invalidateQueries({ queryKey: ['security-observation'] });
	}, [client]);
	const servers = query.data ?? [];
	async function submit(data: SecurityCommand) {
		setError('');
		try {
			unwrap(await mutateSecurity({ data }));
			refresh();
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Security operation unavailable');
		}
	}
	return (
		<>
			{error ? <p role="alert">{error}</p> : null}
			<div className="grid gap-4 lg:grid-cols-2">
				<Card>
					<FieldsForm
						title="Install managed CrowdSec"
						initial={{}}
						fields={[
							{
								name: 'serverId',
								label: 'Server',
								required: true,
								options: servers.map((s) => ({ value: s.serverId, label: s.name })),
							},
							{
								name: 'confirmation',
								label: 'Confirm by entering the server name',
								required: true,
							},
						]}
						onSave={async (v) => {
							if (
								servers.find((s) => s.serverId === v.serverId)?.name !==
								v.confirmation
							) {
								setError('Server name does not match');
								return;
							}
							await submit({
								idempotencyKey: crypto.randomUUID(),
								serverId: v.serverId!,
								command: 'install',
							});
						}}
					/>
					<p className="text-sm text-muted-foreground">
						Creates private persistent services. Existing installations are not adopted.
						Installation alone does not enable HTTP blocking.
					</p>
				</Card>
				<Card>
					<FieldsForm
						title="Create an IP ban"
						fields={[
							{
								name: 'serverId',
								label: 'Managed server',
								required: true,
								options: servers
									.filter((s) => s.managed)
									.map((s) => ({ value: s.serverId, label: s.name })),
							},
							{
								name: 'target',
								label: 'IPv4, IPv6 or normalized CIDR',
								required: true,
							},
							{
								name: 'seconds',
								label: 'Duration in seconds (60–604800)',
								type: 'number',
								min: 60,
								max: 604800,
								required: true,
							},
							{ name: 'reason', label: 'Reason', required: true },
							{
								name: 'confirmation',
								label: 'Confirm by entering the exact target',
								required: true,
							},
							{
								name: 'managementRisk',
								label: 'This can affect administrator access',
								options: [
									{ value: 'no', label: 'Choose acknowledgement' },
									{
										value: 'yes',
										label: 'I checked management access and have console recovery access',
									},
								],
							},
							{
								name: 'broad',
								label: 'Broad network confirmation',
								options: [
									{ value: 'no', label: 'Single address or narrow network' },
									{
										value: 'yes',
										label: 'I explicitly approve blocking this broad network',
									},
								],
							},
						]}
						initial={{ seconds: '3600', managementRisk: 'no', broad: 'no' }}
						onSave={async (v) => {
							if (v.target !== v.confirmation || v.managementRisk !== 'yes') {
								setError('Confirm the target and management access risk');
								return;
							}
							await submit({
								idempotencyKey: crypto.randomUUID(),
								serverId: v.serverId!,
								command: 'block',
								target: v.target!,
								seconds: Number(v.seconds),
								reason: v.reason!,
								acknowledgeBroad: v.broad === 'yes',
								acknowledgeManagementRisk: true,
							});
						}}
					/>
				</Card>
			</div>
			<Card title="Ferrix-created decisions">
				<DataTable
					columns={[
						{ key: 'server', label: 'Server', value: (r) => r.server },
						{ key: 'target', label: 'Target', value: (r) => r.target },
					]}
					rows={servers.flatMap((s) =>
						(s.managed?.manual_decisions ?? []).map((d) => ({
							id: d.operation_id,
							server: s.name,
							serverId: s.serverId,
							target: d.target,
						})),
					)}
					actions={(r) => [
						{
							label: 'Remove Ferrix decision',
							onClick: () =>
								submit({
									idempotencyKey: crypto.randomUUID(),
									serverId: r.serverId,
									command: 'remove',
									decisionOperation: r.id,
								}),
						},
					]}
				/>
			</Card>
			{servers.map((s) => (
				<OperationPanel key={s.serverId} serverId={s.serverId} onSettled={refresh} />
			))}
		</>
	);
}
