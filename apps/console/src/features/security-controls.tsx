import type { SecurityCommand } from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { getDockerOperations } from '@/lib/infrastructure.functions';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview, mutateSecurity } from '@/lib/security.functions';
import { OperationPanel } from './docker-management';
import { SecurityHardening } from './security-hardening';
import { SecurityPolicyEditor } from './security-policy';
export function SecurityControls() {
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['security-observation'],
		queryFn: async () => unwrap(await getSecurityOverview()),
	});
	const operations = useQuery({
		queryKey: ['security-recovery-operations'],
		queryFn: async () => unwrap(await getDockerOperations({ data: {} })),
		refetchInterval: 5000,
	});
	const [error, setError] = useState('');
	const refresh = useCallback(() => {
		void client.invalidateQueries({ queryKey: ['security-observation'] });
		void client.invalidateQueries({ queryKey: ['security-recovery-operations'] });
	}, [client]);
	const servers = query.data ?? [];
	async function submit(data: SecurityCommand) {
		setError('');
		try {
			unwrap(await mutateSecurity({ data }));
			refresh();
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Security operation unavailable');
			throw e;
		}
	}
	return (
		<>
			{error ? <p role="alert">{error}</p> : null}
			{(operations.data ?? []).some(
				(op) => op.type.startsWith('security_') && op.manualIntervention,
			) ? (
				<Card title="Recover interrupted security work">
					<p className="mb-4 text-sm text-muted-foreground">
						Recovery restores the saved configuration for failed policy changes. An
						interrupted install reuses its owned storage. Services may restart; verify
						console recovery access first.
					</p>
					<FieldsForm
						initial={{}}
						title="Review recovery"
						submit="Recover security operation"
						successMessage="Recovery queued. Review the operation status."
						fields={[
							{
								name: 'operationId',
								label: 'Failed security operation',
								required: true,
								options: (operations.data ?? [])
									.filter(
										(op) =>
											op.type.startsWith('security_') &&
											op.manualIntervention,
									)
									.map((op) => ({
										value: op.id,
										label: `${op.resourceName} · ${op.type} · ${op.id}`,
									})),
							},
							{
								name: 'confirmation',
								label: 'Enter the server name to approve recovery and service restarts',
								required: true,
							},
						]}
						onSave={async (values) => {
							const operation = operations.data?.find(
								(op) => op.id === values.operationId,
							);
							const server = servers.find(
								(host) => host.serverId === operation?.serverId,
							);
							if (!operation || !server || values.confirmation !== server.name) {
								throw new Error('Select the operation and confirm its server name');
							}
							await submit({
								command: 'recover',
								serverId: server.serverId,
								recoveryOf: operation.id,
								acknowledgeRestart: true,
								idempotencyKey: crypto.randomUUID(),
							});
						}}
					/>
				</Card>
			) : null}
			<div className="grid gap-4 lg:grid-cols-2">
				<Card>
					<FieldsForm
						title="Install managed CrowdSec"
						submit="Install CrowdSec"
						successMessage="Installation queued. Review the operation status."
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
								throw new Error('Server name does not match');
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
						submit="Queue ban"
						successMessage="Ban queued. Review the operation status."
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
								throw new Error('Confirm the target and management access risk');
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
			<Card title="SysCraft-created decisions">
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
							label: 'Remove SysCraft decision',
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
			<Card title="Rotate CrowdSec remediation credentials">
				<p className="mb-4 text-sm text-muted-foreground">
					Generates a new private bouncer key, verifies it, restarts CrowdSec and Traefik,
					and revokes the previous key. Protected websites may deny requests briefly
					according to their configured failure policy. The key is never displayed.
				</p>
				<FieldsForm
					title="Review credential rotation"
					submit="Rotate bouncer key"
					successMessage="Rotation queued. Review the operation status."
					initial={{ restart: 'no' }}
					fields={[
						{
							name: 'serverId',
							label: 'Rotation server',
							required: true,
							options: servers
								.filter(
									(server) =>
										server.managed?.configuration && server.managed.lapi,
								)
								.map((server) => ({ value: server.serverId, label: server.name })),
						},
						{
							name: 'confirmation',
							label: 'Confirm the server name for credential rotation',
							required: true,
						},
						{
							name: 'restart',
							label: 'Service restarts',
							options: [
								{ value: 'no', label: 'Choose acknowledgement' },
								{
									value: 'yes',
									label: 'I approve restarting CrowdSec and Traefik',
								},
							],
							required: true,
						},
					]}
					onSave={async (values) => {
						const server = servers.find(
							(server) => server.serverId === values.serverId,
						);
						const configuration = server?.managed?.configuration;
						if (
							!server ||
							!configuration ||
							values.confirmation !== server.name ||
							values.restart !== 'yes'
						)
							throw new Error('Confirm the server and approve service restarts.');
						await submit({
							command: 'rotate_key',
							serverId: server.serverId,
							expectedRevision: configuration.revision,
							acknowledgeRestart: true,
							idempotencyKey: crypto.randomUUID(),
						});
					}}
				/>
			</Card>

			<SecurityPolicyEditor />
			<SecurityHardening />
			{servers.map((s) => (
				<OperationPanel key={s.serverId} serverId={s.serverId} onSettled={refresh} />
			))}
		</>
	);
}
