import {
	type DatabaseEngine,
	type DatabasePermissions,
	databasePermissionPreset,
	databasePermissionsSchema,
} from '@syscraft/api-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import {
	Card,
	ConfirmPhrasePanel,
	CopyButton,
	DataTable,
	Field,
	FieldsForm,
	NavLink,
	PageHeader,
	Tabs,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
	addDatabaseInstance,
	getDatabaseCatalog,
	getDatabaseInstances,
	getLegacyWebsiteDatabases,
	mutateDatabase,
	mutateDatabaseInstance,
	revealDatabasePassword,
} from '@/lib/databases.functions';
import { formatBytes, formatDateTime } from '@/lib/format';
import { getDockerOwnership, getInfrastructure } from '@/lib/infrastructure.functions';
import { keys, unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
import * as m from '@/paraglide/messages';
import { OperationPanel } from './docker-management';

const key = keys.databaseInstances;
function useInstances() {
	return useQuery({
		queryKey: key,
		queryFn: async () => unwrap(await getDatabaseInstances()),
		refetchInterval: 20000,
	});
}
export type DatabaseDetailTab = 'overview' | 'users' | 'settings';

export function DatabaseHosting({
	instanceId,
	databaseId,
	tab = 'overview',
	create,
	instances = false,
}: {
	instanceId?: string;
	databaseId?: string;
	tab?: DatabaseDetailTab;
	create?: 'instance' | 'database';
	instances?: boolean;
}) {
	const query = useInstances(),
		client = useQueryClient();
	const [error, setError] = useState(''),
		[busy, setBusy] = useState(false),
		[confirmation, setConfirmation] = useState('');
	const selected = query.data?.find(
		(r) => r.id === instanceId || r.databases.some((d) => d.id === databaseId),
	);
	const logical = selected?.databases.find((d) => d.id === databaseId);
	const refreshResources = useCallback(async () => {
		await Promise.all([
			client.invalidateQueries({ queryKey: key }),
			client.invalidateQueries({ queryKey: keys.databaseCatalog }),
			client.invalidateQueries({ queryKey: keys.backupSources }),
			client.invalidateQueries({ queryKey: keys.fleet }),
		]);
	}, [client]);

	const legacy = useQuery({
		queryKey: ['legacy-website-databases'],
		enabled: !instanceId && !databaseId && !create && !instances,
		queryFn: async () => unwrap(await getLegacyWebsiteDatabases()),
	});
	const [revealed, setRevealed] = useState('');
	useEffect(() => {
		if (!revealed) return;
		const timer = setTimeout(() => setRevealed(''), 30000);
		return () => clearTimeout(timer);
	}, [revealed]);
	const catalog = useQuery({
		queryKey: ['database-catalog', selected?.id, databaseId],
		enabled: selected?.observedState === 'ready',
		queryFn: async () =>
			unwrap(
				await getDatabaseCatalog({
					data: { instanceId: selected!.id, ...(databaseId ? { databaseId } : {}) },
				}),
			),
		refetchInterval: 30000,
	});
	const ownership = useQuery({
		queryKey: ['database-apps', selected?.serverId],
		enabled: Boolean(logical),
		queryFn: async () =>
			unwrap(await getDockerOwnership({ data: { serverId: selected!.serverId } })),
	});

	async function perform(operation: () => Promise<unknown>) {
		setError('');
		setBusy(true);
		try {
			await operation();
			await refreshResources();
			return true;
		} catch (e) {
			setError(e instanceof Error ? e.message : m.common_operation_unavailable());
			return false;
		} finally {
			setBusy(false);
		}
	}
	async function command(
		command: 'inspect' | 'start' | 'stop' | 'restart' | 'delete',
		acknowledge = false,
	) {
		if (!selected) return;
		return perform(async () =>
			unwrap(
				await mutateDatabaseInstance({
					data: {
						instanceId: selected.id,
						idempotencyKey: crypto.randomUUID(),
						command,
						acknowledgeDependencies: acknowledge,
					},
				}),
			),
		);
	}
	if (create === 'instance') return <CreateInstance />;
	if (create === 'database') return <CreateDatabase />;
	return (
		<>
			<PageHeader
				title={
					logical?.name ??
					selected?.name ??
					(instances ? m.db_title_instances() : m.db_title_list())
				}
				description={m.db_desc()}
			>
				<Button asChild>
					<NavLink href="/databases/new">{m.db_create_button()}</NavLink>
				</Button>
				<Button asChild variant="outline">
					<NavLink href="/databases/instances/new">
						{m.db_deploy_instance_button()}
					</NavLink>
				</Button>
			</PageHeader>
			<Tabs
				label={m.db_tabs_aria()}
				active={instances || instanceId ? '/databases/instances' : '/databases'}
				items={[
					{ label: m.db_tab_databases(), href: '/databases' },
					{ label: m.db_tab_instances(), href: '/databases/instances' },
				]}
			/>
			{query.isPending && <p role="status">{m.db_loading()}</p>}
			{(query.error || error) && <p role="alert">{error || query.error?.message}</p>}
			{(instanceId || databaseId) && query.data && !selected && (
				<p role="alert">{m.db_not_found()}</p>
			)}
			{!selected &&
				query.data &&
				(instances ? (
					<DataTable
						rows={query.data}
						columns={[
							{
								key: 'name',
								label: m.db_col_instance(),
								value: (r) => r.name,
								render: (r) => (
									<NavLink href={`/databases/instances/${r.id}`}>
										{r.name}
									</NavLink>
								),
							},
							{
								key: 'engine',
								label: m.db_col_engine(),
								value: (r) => `${r.engine} ${r.version}`,
							},
							{ key: 'server', label: m.db_col_server(), value: (r) => r.serverName },
							{
								key: 'state',
								label: m.db_col_status(),
								value: (r) => translateStatus(r.observedState),
							},
							{
								key: 'databases',
								label: m.db_col_databases(),
								value: (r) => String(r.databases.length),
							},
						]}
					/>
				) : (
					<DataTable
						rows={query.data.flatMap((r) =>
							r.databases.map((d) => ({ ...d, instance: r })),
						)}
						columns={[
							{
								key: 'name',
								label: m.db_col_database(),
								value: (r) => r.name,
								render: (r) => (
									<NavLink href={`/databases/${r.id}`}>{r.name}</NavLink>
								),
							},
							{
								key: 'engine',
								label: m.db_col_engine(),
								value: (r) => r.instance.engine,
							},
							{
								key: 'instance',
								label: m.db_col_instance(),
								value: (r) => r.instance.name,
							},
							{
								key: 'server',
								label: m.db_col_server(),
								value: (r) => r.instance.serverName,
							},
							{
								key: 'status',
								label: m.db_col_status(),
								value: (r) => translateStatus(r.observedState),
							},
						]}
					/>
				))}
			{!selected && !instances && !create && legacy.data && legacy.data.length > 0 && (
				<Card title={m.db_legacy_title()}>
					<p>{m.db_legacy_desc()}</p>
					<DataTable
						rows={legacy.data}
						columns={[
							{
								key: 'database',
								label: m.db_col_database(),
								value: (r) => r.name ?? m.db_legacy_not_observed(),
							},
							{
								key: 'website',
								label: m.db_legacy_col_website(),
								value: (r) => r.website,
								render: (r) => (
									<NavLink href={`/websites/${r.id}`}>{r.website}</NavLink>
								),
							},
							{ key: 'server', label: m.db_col_server(), value: (r) => r.serverName },
							{
								key: 'ownership',
								label: m.db_legacy_col_management(),
								value: () => m.db_legacy_read_only(),
							},
						]}
					/>
				</Card>
			)}
			{selected && (
				<>
					{logical && (
						<Tabs
							label={m.db_detail_tabs_aria()}
							active={
								tab === 'overview'
									? `/databases/${logical.id}`
									: `/databases/${logical.id}/${tab}`
							}
							items={[
								{ label: m.db_tab_overview(), href: `/databases/${logical.id}` },
								{
									label: m.db_tab_users_permissions(),
									href: `/databases/${logical.id}/users`,
								},
								{
									label: m.db_tab_backups(),
									href: `/databases/${logical.id}/backups`,
								},
								{
									label: m.db_tab_settings(),
									href: `/databases/${logical.id}/settings`,
								},
							]}
						/>
					)}
					{catalog.error && (
						<p role="alert">
							{m.db_catalog_unavailable({ message: catalog.error.message })}
						</p>
					)}
					{catalog.data?.drift.length ? (
						<p role="alert">
							{m.db_config_drift({ items: catalog.data.drift.join(', ') })}
						</p>
					) : null}
					{selected.observation?.drift?.length ? (
						<p role="alert">
							{m.db_instance_drift({ items: selected.observation.drift.join(', ') })}
						</p>
					) : null}
					{(!logical || tab === 'overview') && (
						<Card title={m.db_health_title()}>
							<p>
								{selected.engine}{' '}
								{selected.observation?.health?.version ?? selected.version} ·{' '}
								{selected.serverName} · {translateStatus(selected.observedState)}
							</p>
							<p className="text-sm mt-2">
								{m.db_health_connections({
									active: String(
										selected.observation?.metrics?.active_connections ??
											m.common_unavailable(),
									),
									max: String(
										selected.observation?.metrics?.maximum_connections ??
											selected.maxConnections,
									),
									uptime:
										selected.observation?.metrics?.uptime_seconds == null
											? m.common_unavailable()
											: m.db_uptime_seconds({
													seconds: String(
														Math.floor(
															selected.observation.metrics
																.uptime_seconds,
														),
													),
												}),
								})}
							</p>
							<p className="text-sm">
								{m.db_health_sampled({
									sampled: selected.observation?.health
										? formatDateTime(
												selected.observation.health
													.sampled_at_unix_seconds * 1000,
											)
										: m.db_health_no_sample(),
								})}
							</p>
							<p className="text-sm">
								{m.db_health_cpu_memory({
									cpu:
										selected.observation?.container_metrics?.cpu_percent == null
											? m.common_unavailable()
											: `${selected.observation.container_metrics.cpu_percent.toFixed(1)}%`,
									memory: formatBytes(
										selected.observation?.container_metrics?.memory_used_bytes,
										{ unit: 'MiB', decimals: 0 },
									),
								})}
							</p>
							<div className="flex gap-2 mt-4">
								<Button
									variant="outline"
									disabled={busy}
									onClick={() => void command('inspect')}
								>
									{m.db_refresh_health()}
								</Button>
								<Button
									variant="outline"
									disabled={busy}
									onClick={() => void command('start')}
								>
									{m.db_start()}
								</Button>
							</div>
						</Card>
					)}
					{!logical && (
						<Card title={m.db_title_list()}>
							<DataTable
								rows={selected.databases}
								columns={[
									{
										key: 'name',
										label: m.db_col_database(),
										value: (r) => r.name,
										render: (r) => (
											<NavLink href={`/databases/${r.id}`}>{r.name}</NavLink>
										),
									},
									{
										key: 'status',
										label: m.db_col_status(),
										value: (r) => translateStatus(r.observedState),
									},
								]}
							/>
						</Card>
					)}
					{(!logical || tab === 'users') && (
						<Card title={m.db_create_user_title()}>
							<FieldsForm
								fields={[
									{
										name: 'username',
										label: m.db_field_username(),
										required: true,
									},
									...(selected.engine === 'mariadb'
										? [
												{
													name: 'host',
													label: m.db_field_host(),
													required: true,
													hint: m.db_field_host_hint(),
												},
												{
													name: 'wildcard',
													label: m.db_field_wildcard(),
													options: [
														{ value: 'No', label: m.common_no() },
														{ value: 'Yes', label: m.common_yes() },
													],
												},
											]
										: []),
								]}
								initial={{ username: '', host: '', wildcard: 'No' }}
								submit={m.db_create_user_submit()}
								successMessage={m.db_create_user_queued()}
								onSave={async (v) => {
									unwrap(
										await mutateDatabase({
											data: {
												kind: 'create_user',
												instanceId: selected.id,
												idempotencyKey: crypto.randomUUID(),
												username: v.username!,
												host:
													selected.engine === 'mariadb' ? v.host! : null,
												acknowledgeWildcard: v.wildcard === 'Yes',
											},
										}),
									);
									await refreshResources();
								}}
							/>
						</Card>
					)}
					{revealed && (
						<Card title={m.db_revealed_title()}>
							<p>{m.db_revealed_desc()}</p>
							<code>{revealed}</code>
							<Button variant="outline" onClick={() => setRevealed('')}>
								{m.db_revealed_hide()}
							</Button>
						</Card>
					)}
					{(!logical || tab === 'overview' || tab === 'users') && (
						<Card title={m.db_users_title()}>
							<DataTable
								rows={selected.users}
								columns={[
									{
										key: 'username',
										label: m.db_col_user(),
										value: (r) => r.username,
									},
									{
										key: 'host',
										label: m.db_col_scope(),
										value: (r) => r.accountHost ?? m.db_scope_instance_role(),
									},
									{
										key: 'status',
										label: m.db_col_status(),
										value: (r) => translateStatus(r.status),
									},
									{
										key: 'actions',
										label: m.db_col_manage(),
										value: (r) => r.id,
										render: (r) => (
											<div className="flex gap-2">
												<Button
													variant="outline"
													disabled={busy || r.status !== 'active'}
													onClick={() =>
														setConfirmation(`reveal:${r.id}`)
													}
												>
													{m.db_user_reveal()}
												</Button>
												<Button
													variant="outline"
													disabled={busy || r.status !== 'active'}
													onClick={() =>
														setConfirmation(`rotate:${r.id}`)
													}
												>
													{m.db_user_rotate()}
												</Button>
												<Button
													variant="outline"
													disabled={busy || r.status !== 'active'}
													onClick={() => setConfirmation(`user:${r.id}`)}
												>
													{m.db_user_delete()}
												</Button>
											</div>
										),
									},
								]}
							/>
						</Card>
					)}
					{logical && (
						<>
							{(tab === 'overview' || tab === 'settings') && (
								<>
									<Card title={m.db_private_conn_title()}>
										<p>
											{m.db_private_conn_host_port({
												host:
													selected.observation?.hostname ??
													m.common_unavailable(),
												port: String(
													selected.engine === 'mariadb' ? 3306 : 5432,
												),
											})}
										</p>
										<p>{m.db_private_conn_db_net({ name: logical.name })}</p>
										<CopyButton
											text={m.db_copy_connection()}
											label={m.db_copy_connection()}
											value={m.db_copy_payload({
												host:
													selected.observation?.hostname ??
													m.common_unavailable(),
												port: String(
													selected.engine === 'mariadb' ? 3306 : 5432,
												),
												name: logical.name,
											})}
										/>
										<p className="text-sm">{m.db_private_conn_note()}</p>
									</Card>
									<Card title={m.db_storage_title()}>
										<p>
											{m.db_storage_summary({
												size: formatBytes(
													catalog.data?.databases.find(
														(d) => d.id === logical.id,
													)?.information?.bytes,
													{ unit: 'MiB' },
												),
												connections: String(
													catalog.data?.databases.find(
														(d) => d.id === logical.id,
													)?.information?.connections ??
														m.common_unavailable(),
												),
											})}
										</p>
									</Card>
									<Card title={m.db_apps_title()}>
										<p>{m.db_apps_note()}</p>
										{selected.associations
											.filter((a) => a.databaseId === logical.id)
											.map((a) => (
												<p key={a.id}>
													{a.websiteId ? (
														<>
															<NavLink
																href={`/websites/${a.websiteId}`}
															>
																{m.db_apps_wordpress({
																	id: a.websiteId,
																})}
															</NavLink>
															{a.websiteDeleted && (
																<Button
																	variant="outline"
																	disabled={busy}
																	onClick={() =>
																		void perform(async () =>
																			unwrap(
																				await mutateDatabase(
																					{
																						data: {
																							kind: 'detach_website',
																							instanceId:
																								selected.id,
																							idempotencyKey:
																								crypto.randomUUID(),
																							databaseId:
																								logical.id,
																							websiteId:
																								a.websiteId!,
																						},
																					},
																				),
																			),
																		)
																	}
																>
																	{m.db_apps_detach()}
																</Button>
															)}
														</>
													) : (
														m.db_apps_container({
															id: a.containerResourceId ?? '',
														})
													)}
												</p>
											))}
										<FieldsForm
											fields={[
												{
													name: 'container',
													label: m.db_apps_container_label(),
													required: true,
													options: [
														{
															value: '',
															label: m.db_apps_select_app(),
														},
														...(ownership.data ?? [])
															.filter((r) => r.kind === 'container')
															.map((r) => ({
																value: r.id,
																label: r.name,
															})),
													],
												},
												{
													name: 'action',
													label: m.db_apps_action_label(),
													options: [
														{
															value: 'Connect',
															label: m.common_connect(),
														},
														{
															value: 'Disconnect',
															label: m.common_disconnect(),
														},
													],
												},
											]}
											initial={{ container: '', action: 'Connect' }}
											submit={m.db_apps_submit()}
											successMessage={m.db_apps_queued()}
											onSave={async (v) => {
												unwrap(
													await mutateDatabase({
														data: {
															kind: 'associate',
															instanceId: selected.id,
															idempotencyKey: crypto.randomUUID(),
															databaseId: logical.id,
															containerId: v.container!,
															detach: v.action === 'Disconnect',
														},
													}),
												);
												await refreshResources();
											}}
										/>
									</Card>
								</>
							)}
							{(tab === 'overview' || tab === 'users') && (
								<Card title={m.db_perms_title()}>
									<pre className="text-xs whitespace-pre-wrap">
										{JSON.stringify(
											selected.grants
												.filter((g) => g.databaseId === logical.id)
												.map((g) => ({
													user: selected.users.find(
														(u) => u.id === g.userId,
													)?.username,
													permissions: g.policy,
												})),
											null,
											2,
										)}
									</pre>
									<FieldsForm
										fields={[
											{
												name: 'userId',
												label: m.db_perms_user_label(),
												required: true,
												options: [
													{ value: '', label: m.db_perms_select_user() },
													...selected.users
														.filter((u) => u.status === 'active')
														.map((u) => ({
															value: u.id,
															label: u.username,
														})),
												],
											},
											{
												name: 'preset',
												label: m.db_perms_preset_label(),
												options: [
													{
														value: 'read_only',
														label: m.db_perms_preset_read_only(),
													},
													{
														value: 'read_write',
														label: m.db_perms_preset_read_write(),
													},
													{
														value: 'application_owner',
														label: m.db_perms_preset_owner(),
													},
													{
														value: 'revoke',
														label: m.db_perms_preset_revoke(),
													},
												],
											},
										]}
										initial={{ userId: '', preset: 'read_only' }}
										submit={m.db_perms_submit()}
										successMessage={m.db_perms_queued()}
										onSave={async (v) => {
											const policy = databasePermissionPreset(
												selected.engine,
												v.preset === 'revoke'
													? 'read_only'
													: (v.preset as
															| 'read_only'
															| 'read_write'
															| 'application_owner'),
											);
											if (v.preset === 'revoke') {
												if (policy.engine === 'mariadb')
													policy.privileges = [];
												else {
													policy.database_privileges = [];
													policy.schema_privileges = [];
													policy.table_privileges = [];
													policy.sequence_privileges = [];
													policy.routine_execute = false;
													policy.future_objects = false;
												}
											}
											unwrap(
												await mutateDatabase({
													data: {
														kind: 'permissions',
														instanceId: selected.id,
														idempotencyKey: crypto.randomUUID(),
														databaseId: logical.id,
														userId: v.userId!,
														policy,
													},
												}),
											);
											await refreshResources();
										}}
									/>
									<details>
										<summary>{m.db_perms_custom_summary()}</summary>
										<CustomDatabasePermissions
											key={`${selected.engine}:${logical.id}`}
											engine={selected.engine}
											users={selected.users.filter(
												(u) => u.status === 'active',
											)}
											onSave={async (userId, policy) => {
												unwrap(
													await mutateDatabase({
														data: {
															kind: 'permissions',
															instanceId: selected.id,
															databaseId: logical.id,
															userId,
															policy,
															idempotencyKey: crypto.randomUUID(),
														},
													}),
												);
												await refreshResources();
											}}
										/>
									</details>
									<p className="text-sm">{m.db_perms_pg_note()}</p>
								</Card>
							)}
							{(tab === 'overview' || tab === 'settings') && (
								<Card title={m.db_delete_title()}>
									<p>{m.db_delete_desc()}</p>
									<Button
										variant="outline"
										disabled={busy}
										onClick={() => setConfirmation('database')}
									>
										{m.db_delete_review()}
									</Button>
								</Card>
							)}
						</>
					)}
					{!logical && (
						<>
							<Card title={m.db_limits_title()}>
								<FieldsForm
									key={`${selected.cpuCores}:${selected.memoryMib}`}
									fields={[
										{
											name: 'cpu',
											label: m.db_limits_cpu(),
											type: 'number',
											min: 0.1,
											max: 32,
											required: true,
										},
										{
											name: 'memory',
											label: m.db_limits_memory(),
											type: 'number',
											min: 256,
											max: 65536,
											required: true,
										},
										{
											name: 'acknowledge',
											label: m.db_limits_ack(),
											options: [
												{ value: 'No', label: m.common_no() },
												{ value: 'Yes', label: m.common_yes() },
											],
										},
									]}
									initial={{
										cpu: String(selected.cpuCores),
										memory: String(selected.memoryMib),
										acknowledge: 'No',
									}}
									submit={m.db_limits_submit()}
									successMessage={m.db_limits_queued()}
									onSave={async (v) => {
										if (v.acknowledge !== 'Yes')
											throw Error(m.db_limits_ack_error());
										unwrap(
											await mutateDatabaseInstance({
												data: {
													instanceId: selected.id,
													idempotencyKey: crypto.randomUUID(),
													command: 'resources',
													acknowledgeDependencies: true,
													cpuCores: Number(v.cpu),
													memoryMib: Number(v.memory),
												},
											}),
										);
										await refreshResources();
									}}
								/>
							</Card>
							<Card title={m.db_lifecycle_title()}>
								<p>
									{m.db_lifecycle_counts({
										databases: String(selected.databases.length),
										users: String(selected.users.length),
										associations: String(selected.associations.length),
									})}
								</p>
								<p>{m.db_lifecycle_desc()}</p>
								<div className="flex gap-2 mt-4">
									{(
										[
											{ action: 'stop', label: m.docker_action_stop() },
											{ action: 'restart', label: m.docker_action_restart() },
											{ action: 'delete', label: m.docker_action_delete() },
										] as const
									).map(({ action, label }) => (
										<Button
											key={action}
											variant="outline"
											disabled={busy}
											onClick={() => setConfirmation(action)}
										>
											{label}
										</Button>
									))}
								</div>
							</Card>
						</>
					)}
					{confirmation && (
						<Card title={m.db_confirm_title()}>
							<p>{m.db_confirm_desc()}</p>
							<ConfirmPhrasePanel
								phrase={
									confirmation === 'database'
										? (logical?.name ?? '')
										: confirmation.startsWith('user:')
											? (selected.users.find(
													(u) => u.id === confirmation.slice(5),
												)?.username ?? '')
											: selected.name
								}
								mismatchMessage={
									confirmation === 'database'
										? m.db_mismatch_database()
										: confirmation.startsWith('user:')
											? m.db_mismatch_user()
											: m.db_mismatch_instance()
								}
								confirmLabel={m.common_confirm_operation()}
								cancelLabel={m.common_cancel()}
								pending={busy}
								onCancel={() => setConfirmation('')}
								onConfirm={async (typedName) => {
									if (confirmation === 'database' && logical) {
										unwrap(
											await mutateDatabase({
												data: {
													kind: 'delete_database',
													instanceId: selected.id,
													idempotencyKey: crypto.randomUUID(),
													databaseId: logical.id,
													confirmName: typedName,
													acknowledgeNoBackup: true,
												},
											}),
										);
									} else if (confirmation.startsWith('user:')) {
										const id = confirmation.slice(5);
										unwrap(
											await mutateDatabase({
												data: {
													kind: 'delete_user',
													instanceId: selected.id,
													idempotencyKey: crypto.randomUUID(),
													userId: id,
													confirmName: typedName,
												},
											}),
										);
									} else if (confirmation.startsWith('reveal:')) {
										const result = unwrap(
											await revealDatabasePassword({
												data: {
													userId: confirmation.slice(7),
													reason: m.db_reveal_reason(),
												},
											}),
										);
										setRevealed(result.password);
									} else if (confirmation.startsWith('rotate:')) {
										unwrap(
											await mutateDatabase({
												data: {
													kind: 'rotate_password',
													instanceId: selected.id,
													idempotencyKey: crypto.randomUUID(),
													userId: confirmation.slice(7),
													acknowledgeDependencies: true,
												},
											}),
										);
									} else {
										if (
											!(await command(
												confirmation as 'stop' | 'restart' | 'delete',
												true,
											))
										)
											throw Error(m.db_command_not_queued());
									}
									setConfirmation('');
									await refreshResources();
								}}
							/>
						</Card>
					)}
					<OperationPanel
						serverId={selected.serverId}
						resourceId={selected.id}
						onSettled={refreshResources}
					/>
				</>
			)}
		</>
	);
}
function CreateInstance() {
	const client = useQueryClient();
	const [suggestedName, setSuggestedName] = useState('');
	useEffect(() => {
		const adjectives = ['Baffled', 'Bouncy', 'Dapper', 'Grumpy', 'Jolly', 'Sleepy', 'Wobbly'];
		const nouns = ['Biscuit', 'Goose', 'Noodle', 'Pancake', 'Pickle', 'Teapot', 'Wombat'];
		const adjective = adjectives[Math.floor(Math.random() * adjectives.length)];
		const noun = nouns[Math.floor(Math.random() * nouns.length)];
		setSuggestedName(`${adjective} ${noun}`);
	}, []);
	const overview = useQuery({
			queryKey: ['database-servers'],
			queryFn: async () => unwrap(await getInfrastructure()),
		}),
		navigate = useNavigate();
	const servers = overview.data?.servers ?? [];
	return (
		<>
			<PageHeader
				title={m.db_create_instance_title()}
				description={m.db_create_instance_desc()}
			/>
			{overview.error && <p role="alert">{overview.error.message}</p>}
			{!suggestedName || overview.isPending ? (
				<p role="status">{m.db_loading_servers()}</p>
			) : (
				<FieldsForm
					fields={[
						{ name: 'name', label: m.db_field_display_name(), required: true },
						{
							name: 'engine',
							label: m.db_field_engine(),
							options: ['mariadb', 'postgres'],
						},
						{
							name: 'serverId',
							label: m.db_field_target_server(),
							required: true,
							options: [
								{ value: '', label: m.db_field_choose_server() },
								...servers.map((r) => ({
									value: r.server.id,
									label: r.server.name,
								})),
							],
						},
						{
							name: 'cpu',
							label: m.db_limits_cpu(),
							type: 'number',
							required: true,
							min: 0.1,
							max: 32,
						},
						{
							name: 'memory',
							label: m.db_limits_memory(),
							type: 'number',
							required: true,
							min: 256,
							max: 65536,
						},
						{
							name: 'connections',
							label: m.db_field_max_connections(),
							type: 'number',
							required: true,
							min: 10,
							max: 1000,
						},
					]}
					initial={{
						name: suggestedName,
						engine: 'mariadb',
						serverId: selectDefaultServerId(servers),
						cpu: '1',
						memory: '512',
						connections: '50',
					}}
					submit={m.db_deploy_submit()}
					successMessage={m.db_deploy_queued()}
					onSave={async (v) => {
						const engine = v.engine as DatabaseEngine;
						const job = unwrap(
							await addDatabaseInstance({
								data: {
									...(engine === 'mariadb'
										? { engine: 'mariadb' as const, version: '11.8' as const }
										: { engine: 'postgres' as const, version: '18' as const }),
									name: v.name!,
									serverId: v.serverId!,
									idempotencyKey: crypto.randomUUID(),
									cpu_cores: Number(v.cpu),
									memory_mib: Number(v.memory),
									max_connections: Number(v.connections),
								},
							}),
						);
						await client.invalidateQueries({ queryKey: key });
						await navigate({
							to: '/databases/instances/$instanceId',
							params: { instanceId: job.resourceId },
						});
					}}
				/>
			)}
		</>
	);
}
function CreateDatabase() {
	const query = useInstances(),
		client = useQueryClient();
	const [step, setStep] = useState(1),
		[engine, setEngine] = useState<DatabaseEngine>('mariadb'),
		[instanceId, setInstanceId] = useState(''),
		[name, setName] = useState(''),
		[ownerId, setOwnerId] = useState(''),
		[error, setError] = useState(''),
		[busy, setBusy] = useState(false),
		[submitted, setSubmitted] = useState(false);
	const selected = query.data?.find((i) => i.id === instanceId);
	return (
		<>
			<PageHeader
				title={m.db_create_button()}
				description={m.db_create_step_desc({ step: String(step) })}
			/>
			{(error || query.error) && <p role="alert">{error || query.error?.message}</p>}
			{step === 1 && (
				<Card title={m.db_create_step1_title()}>
					<Field
						name="engine"
						label={m.db_field_engine()}
						options={['mariadb', 'postgres']}
						value={engine}
						onChange={(v) => {
							setEngine(v as DatabaseEngine);
							setInstanceId('');
							setOwnerId('');
						}}
					/>
					<Field
						name="instance"
						label={m.db_create_field_instance()}
						options={[
							{ value: '', label: m.db_create_select_instance() },
							...(query.data ?? [])
								.filter(
									(i) =>
										i.engine === engine &&
										i.purpose === 'hosting' &&
										i.observedState === 'ready',
								)
								.map((i) => ({
									value: i.id,
									label: `${i.name} · ${i.serverName}`,
								})),
						]}
						value={instanceId}
						onChange={setInstanceId}
					/>
					<div className="mt-4 flex flex-wrap gap-2">
						<Button asChild variant="outline">
							<NavLink href="/databases/instances/new">
								{m.db_create_deploy_new_instance()}
							</NavLink>
						</Button>
						<Button disabled={!instanceId} onClick={() => setStep(2)}>
							{m.common_next()}
						</Button>
					</div>
				</Card>
			)}
			{step === 2 && selected && (
				<Card title={m.db_create_step2_title()}>
					<Field
						name="name"
						label={m.db_create_field_name()}
						value={name}
						required
						onChange={setName}
					/>
					<p>
						{engine === 'mariadb' ? 'utf8mb4 · utf8mb4_unicode_ci' : 'UTF8 · C.UTF-8'}
					</p>
					{engine === 'postgres' && (
						<Field
							name="owner"
							label={m.db_create_field_owner()}
							value={ownerId}
							onChange={setOwnerId}
							options={[
								{ value: '', label: m.db_create_select_owner() },
								...selected.users
									.filter((u) => u.status === 'active')
									.map((u) => ({ value: u.id, label: u.username })),
							]}
						/>
					)}
					<p>{m.db_create_step2_note()}</p>
					<Button variant="outline" onClick={() => setStep(1)}>
						{m.common_back()}
					</Button>
					<Button
						disabled={!name || (engine === 'postgres' && !ownerId)}
						onClick={() => setStep(3)}
					>
						{m.db_create_review_btn()}
					</Button>
				</Card>
			)}
			{step === 3 && selected && (
				<Card title={m.db_create_step3_title()}>
					<p>
						{engine} · {selected.name} · {selected.serverName} · {name}
					</p>
					<p>{m.db_create_step3_note()}</p>
					<Button
						variant="outline"
						disabled={busy || submitted}
						onClick={() => setStep(2)}
					>
						{m.common_back()}
					</Button>
					<Button
						disabled={busy || submitted}
						onClick={() => {
							setBusy(true);
							setError('');
							void (async () => {
								try {
									unwrap(
										await mutateDatabase({
											data: {
												kind: 'create_database',
												instanceId,
												idempotencyKey: crypto.randomUUID(),
												name,
												ownerId: engine === 'postgres' ? ownerId : null,
											},
										}),
									);
									setSubmitted(true);
									await client.invalidateQueries({ queryKey: key });
								} catch (e) {
									setError(e instanceof Error ? e.message : m.db_create_error());
								} finally {
									setBusy(false);
								}
							})();
						}}
					>
						{m.db_create_button()}
					</Button>
					{submitted && (
						<>
							<p role="status">{m.db_create_queued()}</p>
							<OperationPanel serverId={selected.serverId} resourceId={selected.id} />
							<NavLink href={`/databases/instances/${selected.id}`}>
								{m.db_create_view_instance()}
							</NavLink>
						</>
					)}
				</Card>
			)}
		</>
	);
}

function permissionGroupLabel(name: string): string {
	switch (name) {
		case 'database_privileges':
			return m.db_perm_group_database_privileges();
		case 'schema_privileges':
			return m.db_perm_group_schema_privileges();
		case 'table_privileges':
			return m.db_perm_group_table_privileges();
		case 'sequence_privileges':
			return m.db_perm_group_sequence_privileges();
		case 'privileges':
			return m.db_perm_group_privileges();
		case 'routine_execute':
			return m.db_perm_flag_routine_execute();
		case 'future_objects':
			return m.db_perm_flag_future_objects();
		default:
			return name.replaceAll('_', ' ');
	}
}

export function CustomDatabasePermissions({
	engine,
	users,
	onSave,
}: {
	engine: DatabaseEngine;
	users: { id: string; username: string }[];
	onSave: (userId: string, policy: DatabasePermissions) => Promise<void>;
}) {
	const available = databasePermissionPreset(engine, 'application_owner');
	const [policy, setPolicy] = useState<DatabasePermissions>(() =>
		engine === 'mariadb'
			? { engine, privileges: [] }
			: {
					engine,
					database_privileges: [],
					schema_privileges: [],
					table_privileges: [],
					sequence_privileges: [],
					routine_execute: false,
					future_objects: true,
					database_owner: false,
				},
	);
	const [userId, setUserId] = useState('');
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState('');
	const [error, setError] = useState('');
	return (
		<form
			className="space-y-4 pt-4"
			onSubmit={async (event) => {
				event.preventDefault();
				setBusy(true);
				setError('');
				setMessage('');
				try {
					if (!userId) throw Error(m.db_custom_select_user_error());
					await onSave(userId, databasePermissionsSchema.parse(policy));
					setMessage(m.db_custom_queued());
				} catch (cause) {
					setError(cause instanceof Error ? cause.message : m.db_custom_unavailable());
				} finally {
					setBusy(false);
				}
			}}
		>
			<Field
				name="custom-user"
				label={m.db_custom_user_label()}
				value={userId}
				onChange={setUserId}
				options={[
					{ value: '', label: m.db_perms_select_user() },
					...users.map((u) => ({ value: u.id, label: u.username })),
				]}
			/>
			{Object.entries(available)
				.filter(([name]) => name !== 'engine' && name !== 'database_owner')
				.map(([name, values]) => {
					const current = (policy as unknown as Record<string, unknown>)[name];
					const label = permissionGroupLabel(name);
					return Array.isArray(values) ? (
						<fieldset key={name} className="space-y-2">
							<legend className="capitalize">{label}</legend>
							<div className="flex flex-wrap gap-4">
								{values.map((value: string) => (
									<label key={value} className="flex items-center gap-2 text-sm">
										<Input
											type="checkbox"
											checked={(current as string[]).includes(value)}
											onChange={(e) =>
												setPolicy({
													...policy,
													[name]: e.target.checked
														? [...(current as string[]), value]
														: (current as string[]).filter(
																(v) => v !== value,
															),
												} as DatabasePermissions)
											}
										/>
										{value.replaceAll('_', ' ')}
									</label>
								))}
							</div>
						</fieldset>
					) : (
						<label key={name} className="flex items-center gap-2 capitalize">
							<Input
								type="checkbox"
								checked={Boolean(current)}
								onChange={(e) =>
									setPolicy({
										...policy,
										[name]: e.target.checked,
									} as DatabasePermissions)
								}
							/>
							{label}
						</label>
					);
				})}
			<p className="text-sm">{m.db_custom_note()}</p>
			{error && <p role="alert">{error}</p>}
			{message && <p role="status">{message}</p>}
			<Button type="submit" disabled={busy || !userId}>
				{m.db_custom_submit()}
			</Button>
		</form>
	);
}
