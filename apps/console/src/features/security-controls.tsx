import type { SecurityCommand } from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { getDockerOperations } from '@/lib/infrastructure.functions';
import { unwrap } from '@/lib/providers';
import { getSecurityOverview, mutateSecurity } from '@/lib/security.functions';
import * as m from '@/paraglide/messages';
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
			setError(e instanceof Error ? e.message : m.sec_op_unavailable());
			throw e;
		}
	}
	return (
		<>
			{error ? <p role="alert">{error}</p> : null}
			{(operations.data ?? []).some(
				(op) => op.type.startsWith('security_') && op.manualIntervention,
			) ? (
				<Card title={m.sec_recover_title()}>
					<p className="mb-4 text-sm text-muted-foreground">{m.sec_recover_desc()}</p>
					<FieldsForm
						initial={{}}
						title={m.sec_recover_form_title()}
						submit={m.sec_recover_submit()}
						successMessage={m.sec_recover_queued()}
						fields={[
							{
								name: 'operationId',
								label: m.sec_recover_field_op(),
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
								label: m.sec_recover_field_confirm(),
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
								throw new Error(m.sec_recover_error());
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
						title={m.sec_install_title()}
						submit={m.sec_install_submit()}
						successMessage={m.sec_install_queued()}
						initial={{}}
						fields={[
							{
								name: 'serverId',
								label: m.proxy_col_server(),
								required: true,
								options: servers.map((s) => ({ value: s.serverId, label: s.name })),
							},
							{
								name: 'confirmation',
								label: m.sec_install_confirm(),
								required: true,
							},
						]}
						onSave={async (v) => {
							if (
								servers.find((s) => s.serverId === v.serverId)?.name !==
								v.confirmation
							) {
								throw new Error(m.sec_install_mismatch());
							}
							await submit({
								idempotencyKey: crypto.randomUUID(),
								serverId: v.serverId!,
								command: 'install',
							});
						}}
					/>
					<p className="text-sm text-muted-foreground">{m.sec_install_note()}</p>
				</Card>
				<Card>
					<FieldsForm
						title={m.sec_ban_title()}
						submit={m.sec_ban_submit()}
						successMessage={m.sec_ban_queued()}
						fields={[
							{
								name: 'serverId',
								label: m.sec_ban_field_server(),
								required: true,
								options: servers
									.filter((s) => s.managed)
									.map((s) => ({ value: s.serverId, label: s.name })),
							},
							{
								name: 'target',
								label: m.sec_ban_field_target(),
								required: true,
							},
							{
								name: 'seconds',
								label: m.sec_ban_field_seconds(),
								type: 'number',
								min: 60,
								max: 604800,
								required: true,
							},
							{ name: 'reason', label: m.sec_ban_field_reason(), required: true },
							{
								name: 'confirmation',
								label: m.sec_ban_field_confirm(),
								required: true,
							},
							{
								name: 'managementRisk',
								label: m.sec_ban_field_risk(),
								options: [
									{ value: 'no', label: m.sec_ban_choose_ack() },
									{
										value: 'yes',
										label: m.sec_ban_ack_risk(),
									},
								],
							},
							{
								name: 'broad',
								label: m.sec_ban_field_broad(),
								options: [
									{ value: 'no', label: m.sec_ban_broad_narrow() },
									{
										value: 'yes',
										label: m.sec_ban_broad_approve(),
									},
								],
							},
						]}
						initial={{ seconds: '3600', managementRisk: 'no', broad: 'no' }}
						onSave={async (v) => {
							if (v.target !== v.confirmation || v.managementRisk !== 'yes') {
								throw new Error(m.sec_ban_error());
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
			<Card title={m.sec_decisions_title()}>
				<DataTable
					columns={[
						{ key: 'server', label: m.proxy_col_server(), value: (r) => r.server },
						{
							key: 'target',
							label: m.sec_decisions_col_target(),
							value: (r) => r.target,
						},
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
							label: m.sec_decisions_remove(),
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
			<Card title={m.sec_rotate_title()}>
				<p className="mb-4 text-sm text-muted-foreground">{m.sec_rotate_desc()}</p>
				<FieldsForm
					title={m.sec_rotate_form_title()}
					submit={m.sec_rotate_submit()}
					successMessage={m.sec_rotate_queued()}
					initial={{ restart: 'no' }}
					fields={[
						{
							name: 'serverId',
							label: m.sec_rotate_field_server(),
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
							label: m.sec_rotate_field_confirm(),
							required: true,
						},
						{
							name: 'restart',
							label: m.sec_rotate_field_restart(),
							options: [
								{ value: 'no', label: m.sec_ban_choose_ack() },
								{
									value: 'yes',
									label: m.sec_rotate_ack_restart(),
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
							throw new Error(m.sec_rotate_error());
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
