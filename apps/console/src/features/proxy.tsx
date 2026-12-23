import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
	Card,
	DataTable,
	FieldsForm,
	NavLink,
	PageHeader,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { unwrap } from '@/lib/providers';
import { getProxies, mutateProxy } from '@/lib/proxy.functions';
import * as m from '@/paraglide/messages';
import { DockerLogs } from './docker-logs';
import { OperationPanel } from './docker-management';
export function Proxies({ serverId }: { serverId?: string }) {
	const client = useQueryClient(),
		[error, setError] = useState(''),
		[pending, setPending] = useState(false);
	const query = useQuery({
		queryKey: ['proxies'],
		queryFn: async () => unwrap(await getProxies()),
		refetchInterval: 10000,
	});
	const selected = query.data?.find((row) => row.server.id === serverId);
	const httpPort = selected?.observation?.ports?.['8080/tcp']?.[0]?.HostPort;
	const httpsPort = selected?.observation?.ports?.['8443/tcp']?.[0]?.HostPort;
	const canConfigureAcme =
		httpPort === '80' &&
		httpsPort === '443' &&
		selected?.observation?.acme_environment === null;
	async function command(id: string, command: 'start' | 'stop' | 'restart') {
		setPending(true);
		setError('');
		try {
			unwrap(
				await mutateProxy({
					data: { serverId: id, idempotencyKey: crypto.randomUUID(), command },
				}),
			);
			await client.invalidateQueries({ queryKey: ['proxies'] });
		} catch (e) {
			setError(e instanceof Error ? e.message : m.proxy_submit_error());
		} finally {
			setPending(false);
		}
	}
	return (
		<>
			<PageHeader
				title={
					selected
						? m.proxy_title_server({ server: selected.server.name })
						: m.proxy_title_list()
				}
				description={m.proxy_desc()}
			/>
			{query.isPending && <p role="status">{m.proxy_loading()}</p>}
			{(query.error || error) && <p role="alert">{error || query.error?.message}</p>}
			{!serverId && query.data && (
				<DataTable
					rows={query.data.map((row) => ({ ...row, id: row.server.id }))}
					columns={[
						{
							key: 'server',
							label: m.proxy_col_server(),
							value: (r) => r.server.name,
							render: (r) => (
								<NavLink href={`/proxy/${r.server.id}`}>{r.server.name}</NavLink>
							),
						},
						{
							key: 'state',
							label: m.proxy_col_status(),
							value: (r) =>
								r.error ??
								(r.observation?.status
									? translateStatus(r.observation.status)
									: m.common_unavailable()),
						},
						{
							key: 'version',
							label: m.proxy_col_version(),
							value: (r) => r.observation?.version ?? m.proxy_unknown(),
						},
						{
							key: 'routes',
							label: m.proxy_col_routes(),
							value: (r) =>
								r.observation?.observation === 'available'
									? String(r.observation.routers?.length ?? 0)
									: m.common_unavailable(),
						},
					]}
				/>
			)}
			{selected && (
				<>
					{selected.error && (
						<p role="alert">{m.proxy_agent_unavailable({ error: selected.error })}</p>
					)}
					{selected.observation?.installed ? (
						<>
							<Card title="Traefik">
								<p>
									{m.proxy_status_line({
										status: translateStatus(selected.observation.status),
										version: selected.observation.version ?? m.proxy_unknown(),
									})}
								</p>
								<p className="mt-2 text-sm">
									{selected.observation.acme_environment
										? m.proxy_acme_configured({
												env: selected.observation.acme_environment,
											})
										: selected.observation.acme_environment === null
											? m.proxy_acme_unconfigured()
											: m.proxy_acme_unavailable()}
								</p>
								{selected.observation.observation === 'unavailable' && (
									<p className="my-4 text-xs leading-relaxed text-muted-foreground">
										{m.proxy_obs_unavailable_note()}
									</p>
								)}
								<div className="flex gap-2 mt-4">
									{(
										[
											{ action: 'start', label: m.proxy_action_start() },
											{ action: 'stop', label: m.proxy_action_stop() },
											{ action: 'restart', label: m.proxy_action_restart() },
										] as const
									).map(({ action, label }) => (
										<Button
											key={action}
											variant="outline"
											disabled={pending}
											onClick={() => void command(selected.server.id, action)}
										>
											{label}
										</Button>
									))}
								</div>
							</Card>
							{httpPort &&
								httpsPort &&
								selected.observation.status === 'running' &&
								(canConfigureAcme ||
									selected.observation.observation !== 'available') && (
									<Card title={m.proxy_migrate_title()}>
										<p className="mb-4 text-sm">{m.proxy_migrate_desc()}</p>
										<FieldsForm
											fields={
												canConfigureAcme
													? [
															{
																name: 'acme',
																label: m.proxy_field_acme(),
																options: [
																	{
																		value: 'staging',
																		label: m.proxy_acme_staging(),
																	},
																	{
																		value: 'production',
																		label: m.proxy_acme_production(),
																	},
																],
																required: true,
															},
															{
																name: 'email',
																label: m.proxy_field_acme_email(),
																type: 'email',
																required: true,
															},
														]
													: []
											}
											initial={{ acme: 'staging' }}
											submit={m.proxy_migrate_submit()}
											successMessage={m.proxy_migrate_queued()}
											onSave={async (values) => {
												const acme:
													| {
															email: string;
															environment: 'staging' | 'production';
													  }
													| undefined =
													canConfigureAcme &&
													(values.acme === 'staging' ||
														values.acme === 'production')
														? {
																environment: values.acme,
																email: values.email?.trim() ?? '',
															}
														: undefined;
												unwrap(
													await mutateProxy({
														data: {
															serverId: selected.server.id,
															idempotencyKey: crypto.randomUUID(),
															command: 'migrate',
															settings: {
																http_port: Number(httpPort),
																https_port: Number(httpsPort),
																access_logs: false,
																acme,
															},
														},
													}),
												);
												await client.invalidateQueries({
													queryKey: ['proxies'],
												});
											}}
										/>
									</Card>
								)}
							<Card title={m.proxy_routes_title()}>
								<DataTable
									rows={(selected.observation.routers ?? []).map((r) => ({
										...r,
										id: r.name,
									}))}
									columns={[
										{
											key: 'rule',
											label: m.proxy_col_rule(),
											value: (r) => r.rule ?? m.proxy_unknown(),
										},
										{
											key: 'service',
											label: m.proxy_col_service(),
											value: (r) => r.service ?? m.proxy_unknown(),
										},
										{
											key: 'status',
											label: m.proxy_col_status(),
											value: (r) =>
												r.status
													? translateStatus(r.status)
													: m.proxy_unknown(),
										},
									]}
								/>
							</Card>
							{selected.observation.docker_id && (
								<DockerLogs
									serverId={selected.server.id}
									id={selected.observation.docker_id}
								/>
							)}
						</>
					) : (
						selected.observation && (
							<Card title={m.proxy_install_title()}>
								<p className="text-sm mb-4">{m.proxy_install_desc()}</p>
								<FieldsForm
									fields={(values) => [
										{
											name: 'http',
											label: m.proxy_field_http_port(),
											required: true,
										},
										{
											name: 'https',
											label: m.proxy_field_https_port(),
											required: true,
										},
										{
											name: 'acme',
											label: m.proxy_field_acme(),
											options: [
												{
													value: 'disabled',
													label: m.proxy_acme_disabled(),
												},
												{
													value: 'staging',
													label: m.proxy_acme_staging(),
												},
												{
													value: 'production',
													label: m.proxy_acme_production(),
												},
											],
										},
										...(values.acme === 'staging' ||
										values.acme === 'production'
											? [
													{
														name: 'email',
														label: m.proxy_field_acme_email(),
														type: 'email',
														required: true,
													},
												]
											: []),
									]}
									initial={{ http: '8080', https: '8443', acme: 'disabled' }}
									normalizeValues={(values, field) =>
										field === 'acme' && values.acme !== 'disabled'
											? { ...values, http: '80', https: '443' }
											: values
									}
									submit={m.proxy_install_submit()}
									successMessage={m.proxy_install_queued()}
									onSave={async (values) => {
										unwrap(
											await mutateProxy({
												data: {
													serverId: selected.server.id,
													idempotencyKey: crypto.randomUUID(),
													command: 'install',
													settings: {
														http_port: Number(values.http),
														https_port: Number(values.https),
														access_logs: false,
														...((values.acme === 'staging' ||
															values.acme === 'production') &&
														values.email
															? {
																	acme: {
																		email:
																			values.email?.trim() ??
																			'',
																		environment: values.acme,
																	},
																}
															: {}),
													},
												},
											}),
										);
										await client.invalidateQueries({ queryKey: ['proxies'] });
									}}
								/>
							</Card>
						)
					)}
					<OperationPanel serverId={selected.server.id} />
				</>
			)}
		</>
	);
}
