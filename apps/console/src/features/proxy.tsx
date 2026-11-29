import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, DataTable, FieldsForm, NavLink, PageHeader } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { unwrap } from '@/lib/providers';
import { getProxies, mutateProxy } from '@/lib/proxy.functions';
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
			setError(e instanceof Error ? e.message : 'Unable to submit operation');
		} finally {
			setPending(false);
		}
	}
	return (
		<>
			<PageHeader
				title={selected ? `Reverse proxy · ${selected.server.name}` : 'Reverse proxies'}
				description="Manage routing infrastructure on each server."
			/>
			{query.isPending && <p role="status">Loading reverse proxies…</p>}
			{(query.error || error) && <p role="alert">{error || query.error?.message}</p>}
			{!serverId && query.data && (
				<DataTable
					rows={query.data.map((row) => ({ ...row, id: row.server.id }))}
					columns={[
						{
							key: 'server',
							label: 'Server',
							value: (r) => r.server.name,
							render: (r) => (
								<NavLink href={`/proxy/${r.server.id}`}>{r.server.name}</NavLink>
							),
						},
						{
							key: 'state',
							label: 'Status',
							value: (r) => r.error ?? r.observation?.status ?? 'Unavailable',
						},
						{
							key: 'version',
							label: 'Version',
							value: (r) => r.observation?.version ?? 'Unknown',
						},
						{
							key: 'routes',
							label: 'Observed routes',
							value: (r) =>
								r.observation?.observation === 'available'
									? String(r.observation.routers?.length ?? 0)
									: 'Unavailable',
						},
					]}
				/>
			)}
			{selected && (
				<>
					{selected.error && (
						<p role="alert">The agent is unavailable: {selected.error}</p>
					)}
					{selected.observation?.installed ? (
						<>
							<Card title="Traefik">
								<p>
									Status: {selected.observation.status} · Version:{' '}
									{selected.observation.version ?? 'Unknown'}
								</p>
								<p className="mt-2 text-sm">
									{selected.observation.acme_environment
										? `ACME resolver configured · Let's Encrypt ${selected.observation.acme_environment}`
										: selected.observation.acme_environment === null
											? 'ACME resolver unconfigured'
											: 'ACME configuration unavailable'}
								</p>
								{selected.observation.observation === 'unavailable' && (
									<p className="my-4 text-xs leading-relaxed text-muted-foreground">
										Routing observation is unavailable. Older HTTP installations
										retain their existing configuration.
									</p>
								)}
								<div className="flex gap-2 mt-4">
									{(['start', 'stop', 'restart'] as const).map((action) => (
										<Button
											key={action}
											variant="outline"
											disabled={pending}
											onClick={() => void command(selected.server.id, action)}
										>
											{action[0]?.toUpperCase()}
											{action.slice(1)}
										</Button>
									))}
								</div>
							</Card>
							{httpPort &&
								httpsPort &&
								selected.observation.status === 'running' &&
								(canConfigureAcme ||
									selected.observation.observation !== 'available') && (
									<Card title="Migrate managed Traefik">
										<p className="mb-4 text-sm">
											Migration briefly interrupts traffic and keeps the
											existing ports and routing data.
										</p>
										<FieldsForm
											fields={
												canConfigureAcme
													? [
															{
																name: 'acme',
																label: 'ACME resolver',
																options: [
																	{
																		value: 'staging',
																		label: 'Let’s Encrypt staging',
																	},
																	{
																		value: 'production',
																		label: 'Let’s Encrypt production',
																	},
																],
																required: true,
															},
															{
																name: 'email',
																label: 'ACME contact email',
																type: 'email',
																required: true,
															},
														]
													: []
											}
											initial={{ acme: 'staging' }}
											submit="Migrate Traefik"
											successMessage="Traefik migration queued."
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
							<Card title="Observed routes">
								<DataTable
									rows={(selected.observation.routers ?? []).map((r) => ({
										...r,
										id: r.name,
									}))}
									columns={[
										{
											key: 'rule',
											label: 'Domain rule',
											value: (r) => r.rule ?? 'Unknown',
										},
										{
											key: 'service',
											label: 'Service',
											value: (r) => r.service ?? 'Unknown',
										},
										{
											key: 'status',
											label: 'Status',
											value: (r) => r.status ?? 'Unknown',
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
							<Card title="Install Traefik">
								<p className="text-sm mb-4">
									Uses dedicated ports and persistent routing storage. Existing
									listeners remain untouched; conflicts stop installation. ACME
									setup requires ports 80 and 443. Certificate issuance requires a
									hosted site HTTPS route.
								</p>
								<FieldsForm
									fields={(values) => [
										{ name: 'http', label: 'HTTP port', required: true },
										{ name: 'https', label: 'HTTPS port', required: true },
										{
											name: 'acme',
											label: 'ACME resolver',
											options: [
												{ value: 'disabled', label: 'Disabled' },
												{
													value: 'staging',
													label: 'Let’s Encrypt staging',
												},
												{
													value: 'production',
													label: 'Let’s Encrypt production',
												},
											],
										},
										...(values.acme === 'staging' ||
										values.acme === 'production'
											? [
													{
														name: 'email',
														label: 'ACME contact email',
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
									submit="Install Traefik"
									successMessage="Traefik installation queued."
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
