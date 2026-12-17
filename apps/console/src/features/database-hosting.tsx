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
	CopyButton,
	DataTable,
	Field,
	FieldsForm,
	NavLink,
	PageHeader,
	Tabs,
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
import { formatBytes } from '@/lib/format';
import { getDockerOwnership, getInfrastructure } from '@/lib/infrastructure.functions';
import { keys, unwrap } from '@/lib/providers';
import { selectDefaultServerId } from '@/lib/server-selection';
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
			setError(e instanceof Error ? e.message : 'Operation unavailable');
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
					(instances ? 'Database instances' : 'Databases')
				}
				description="Managed MariaDB and PostgreSQL hosting."
			>
				<Button asChild>
					<NavLink href="/databases/new">Create database</NavLink>
				</Button>
				<Button asChild variant="outline">
					<NavLink href="/databases/instances/new">Deploy instance</NavLink>
				</Button>
			</PageHeader>
			<Tabs
				label="Database sections"
				active={instances || instanceId ? '/databases/instances' : '/databases'}
				items={[
					{ label: 'Databases', href: '/databases' },
					{ label: 'Instances', href: '/databases/instances' },
				]}
			/>
			{query.isPending && <p role="status">Loading databases…</p>}
			{(query.error || error) && <p role="alert">{error || query.error?.message}</p>}
			{(instanceId || databaseId) && query.data && !selected && (
				<p role="alert">Managed resource not found.</p>
			)}
			{!selected &&
				query.data &&
				(instances ? (
					<DataTable
						rows={query.data}
						columns={[
							{
								key: 'name',
								label: 'Instance',
								value: (r) => r.name,
								render: (r) => (
									<NavLink href={`/databases/instances/${r.id}`}>
										{r.name}
									</NavLink>
								),
							},
							{
								key: 'engine',
								label: 'Engine',
								value: (r) => `${r.engine} ${r.version}`,
							},
							{ key: 'server', label: 'Server', value: (r) => r.serverName },
							{ key: 'state', label: 'Status', value: (r) => r.observedState },
							{
								key: 'databases',
								label: 'Databases',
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
								label: 'Database',
								value: (r) => r.name,
								render: (r) => (
									<NavLink href={`/databases/${r.id}`}>{r.name}</NavLink>
								),
							},
							{ key: 'engine', label: 'Engine', value: (r) => r.instance.engine },
							{ key: 'instance', label: 'Instance', value: (r) => r.instance.name },
							{ key: 'server', label: 'Server', value: (r) => r.instance.serverName },
							{ key: 'status', label: 'Status', value: (r) => r.observedState },
						]}
					/>
				))}
			{!selected && !instances && !create && legacy.data && legacy.data.length > 0 && (
				<Card title="Existing WordPress databases">
					<p>
						Existing databases and credentials remain unchanged. Management adoption
						requires explicit review.
					</p>
					<DataTable
						rows={legacy.data}
						columns={[
							{
								key: 'database',
								label: 'Database',
								value: (r) => r.name ?? 'Not observed',
							},
							{
								key: 'website',
								label: 'Website',
								value: (r) => r.website,
								render: (r) => (
									<NavLink href={`/websites/${r.id}`}>{r.website}</NavLink>
								),
							},
							{ key: 'server', label: 'Server', value: (r) => r.serverName },
							{
								key: 'ownership',
								label: 'Management',
								value: () => 'Existing · read only',
							},
						]}
					/>
				</Card>
			)}
			{selected && (
				<>
					{logical && (
						<Tabs
							label="Database detail sections"
							active={
								tab === 'overview'
									? `/databases/${logical.id}`
									: `/databases/${logical.id}/${tab}`
							}
							items={[
								{ label: 'Overview', href: `/databases/${logical.id}` },
								{
									label: 'Users & Permissions',
									href: `/databases/${logical.id}/users`,
								},
								{ label: 'Backups', href: `/databases/${logical.id}/backups` },
								{ label: 'Settings', href: `/databases/${logical.id}/settings` },
							]}
						/>
					)}
					{catalog.error && (
						<p role="alert">Catalog unavailable: {catalog.error.message}</p>
					)}
					{catalog.data?.drift.length ? (
						<p role="alert">Configuration drift: {catalog.data.drift.join(', ')}</p>
					) : null}
					{selected.observation?.drift?.length ? (
						<p role="alert">Instance drift: {selected.observation.drift.join(', ')}</p>
					) : null}
					{(!logical || tab === 'overview') && (
						<Card title="Instance health">
							<p>
								{selected.engine}{' '}
								{selected.observation?.health?.version ?? selected.version} ·{' '}
								{selected.serverName} · {selected.observedState}
							</p>
							<p className="text-sm mt-2">
								Connections:{' '}
								{selected.observation?.metrics?.active_connections ?? 'Unavailable'}{' '}
								/{' '}
								{selected.observation?.metrics?.maximum_connections ??
									selected.maxConnections}{' '}
								· Uptime:{' '}
								{selected.observation?.metrics?.uptime_seconds == null
									? 'Unavailable'
									: `${Math.floor(selected.observation.metrics.uptime_seconds)} seconds`}
							</p>
							<p className="text-sm">
								Sampled:{' '}
								{selected.observation?.health
									? new Date(
											selected.observation.health.sampled_at_unix_seconds *
												1000,
										).toLocaleString()
									: 'No authenticated sample'}
							</p>
							<p className="text-sm">
								CPU:{' '}
								{selected.observation?.container_metrics?.cpu_percent == null
									? 'Unavailable'
									: `${selected.observation.container_metrics.cpu_percent.toFixed(1)}%`}{' '}
								· Memory:{' '}
								{formatBytes(
									selected.observation?.container_metrics?.memory_used_bytes,
									{ unit: 'MiB', decimals: 0 },
								)}
							</p>
							<div className="flex gap-2 mt-4">
								<Button
									variant="outline"
									disabled={busy}
									onClick={() => void command('inspect')}
								>
									Refresh health
								</Button>
								<Button
									variant="outline"
									disabled={busy}
									onClick={() => void command('start')}
								>
									Start
								</Button>
							</div>
						</Card>
					)}
					{!logical && (
						<Card title="Databases">
							<DataTable
								rows={selected.databases}
								columns={[
									{
										key: 'name',
										label: 'Database',
										value: (r) => r.name,
										render: (r) => (
											<NavLink href={`/databases/${r.id}`}>{r.name}</NavLink>
										),
									},
									{
										key: 'status',
										label: 'Status',
										value: (r) => r.observedState,
									},
								]}
							/>
						</Card>
					)}
					{(!logical || tab === 'users') && (
						<Card title="Create application user">
							<FieldsForm
								fields={[
									{ name: 'username', label: 'Username', required: true },
									...(selected.engine === 'mariadb'
										? [
												{
													name: 'host',
													label: 'Allowed address or network/netmask',
													required: true,
													hint: 'Use an exact address or IPv4 network/netmask. A wildcard needs explicit acknowledgement.',
												},
												{
													name: 'wildcard',
													label: 'Acknowledge wildcard host access',
													options: ['No', 'Yes'],
												},
											]
										: []),
								]}
								initial={{ username: '', host: '', wildcard: 'No' }}
								submit="Create user"
								successMessage="User creation queued. Follow the operation below."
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
						<Card title="Temporary credential">
							<p>This password clears after 30 seconds.</p>
							<code>{revealed}</code>
							<Button variant="outline" onClick={() => setRevealed('')}>
								Hide password
							</Button>
						</Card>
					)}
					{(!logical || tab === 'overview' || tab === 'users') && (
						<Card title="Application users">
							<DataTable
								rows={selected.users}
								columns={[
									{ key: 'username', label: 'User', value: (r) => r.username },
									{
										key: 'host',
										label: 'Account scope',
										value: (r) => r.accountHost ?? 'Instance role',
									},
									{ key: 'status', label: 'Status', value: (r) => r.status },
									{
										key: 'actions',
										label: 'Manage',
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
													Reveal password
												</Button>
												<Button
													variant="outline"
													disabled={busy || r.status !== 'active'}
													onClick={() =>
														setConfirmation(`rotate:${r.id}`)
													}
												>
													Rotate password
												</Button>
												<Button
													variant="outline"
													disabled={busy || r.status !== 'active'}
													onClick={() => setConfirmation(`user:${r.id}`)}
												>
													Delete user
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
									<Card title="Private connection">
										<p>
											Host: {selected.observation?.hostname ?? 'Unavailable'}{' '}
											· Port: {selected.engine === 'mariadb' ? 3306 : 5432}
										</p>
										<p>Database: {logical.name} · Private Docker network</p>
										<CopyButton
											text="Copy connection details"
											label="Copy connection details"
											value={`Host: ${selected.observation?.hostname ?? 'Unavailable'}\nPort: ${selected.engine === 'mariadb' ? 3306 : 5432}\nDatabase: ${logical.name}\nNetwork: private Docker`}
										/>
										<p className="text-sm">
											Passwords are never included in database details.
											Connect an application through an explicit deployment
											operation.
										</p>
									</Card>
									<Card title="Database storage">
										<p>
											{formatBytes(
												catalog.data?.databases.find(
													(d) => d.id === logical.id,
												)?.information?.bytes,
												{ unit: 'MiB' },
											)}{' '}
											· Connections:{' '}
											{catalog.data?.databases.find(
												(d) => d.id === logical.id,
											)?.information?.connections ?? 'Unavailable'}
										</p>
									</Card>
									<Card title="Application connections">
										<p>
											Network associations do not inject credentials.
											Configure credentials through an explicit application
											deployment.
										</p>
										{selected.associations
											.filter((a) => a.databaseId === logical.id)
											.map((a) => (
												<p key={a.id}>
													{a.websiteId ? (
														<>
															<NavLink
																href={`/websites/${a.websiteId}`}
															>
																WordPress website {a.websiteId}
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
																	Detach removed website
																</Button>
															)}
														</>
													) : (
														`Container ${a.containerResourceId}`
													)}
												</p>
											))}
										<FieldsForm
											fields={[
												{
													name: 'container',
													label: 'Managed container',
													required: true,
													options: [
														{
															value: '',
															label: 'Select an application',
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
													label: 'Connection action',
													options: ['Connect', 'Disconnect'],
												},
											]}
											initial={{ container: '', action: 'Connect' }}
											submit="Update application connection"
											successMessage="Network connection operation queued."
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
								<Card title="Database permissions">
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
												label: 'Application user',
												required: true,
												options: [
													{ value: '', label: 'Select a user' },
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
												label: 'Permissions',
												options: [
													'read_only',
													'read_write',
													'application_owner',
													'revoke',
												],
											},
										]}
										initial={{ userId: '', preset: 'read_only' }}
										submit="Apply permissions"
										successMessage="Permission change queued."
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
										<summary>Custom permissions</summary>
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
									<p className="text-sm">
										PostgreSQL future grants apply to objects created by the
										database owner in the public schema. Ownership cannot be
										revoked through a permission preset.
									</p>
								</Card>
							)}
							{(tab === 'overview' || tab === 'settings') && (
								<Card title="Delete database">
									<p>
										Deletion permanently removes this database. No verified
										recovery point is available. Associated applications must be
										detached first.
									</p>
									<Button
										variant="outline"
										disabled={busy}
										onClick={() => setConfirmation('database')}
									>
										Review deletion
									</Button>
								</Card>
							)}
						</>
					)}
					{!logical && (
						<>
							<Card title="Resource limits">
								<FieldsForm
									key={`${selected.cpuCores}:${selected.memoryMib}`}
									fields={[
										{
											name: 'cpu',
											label: 'CPU cores',
											type: 'number',
											min: 0.1,
											max: 32,
											required: true,
										},
										{
											name: 'memory',
											label: 'Memory (MiB)',
											type: 'number',
											min: 256,
											max: 65536,
											required: true,
										},
										{
											name: 'acknowledge',
											label: 'I reviewed all dependent applications and the absence of a verified recovery point',
											options: ['No', 'Yes'],
										},
									]}
									initial={{
										cpu: String(selected.cpuCores),
										memory: String(selected.memoryMib),
										acknowledge: 'No',
									}}
									submit="Update resource limits"
									successMessage="Resource update queued."
									onSave={async (v) => {
										if (v.acknowledge !== 'Yes')
											throw Error(
												'Review dependencies before changing limits',
											);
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
							<Card title="Lifecycle and dependencies">
								<p>
									{selected.databases.length} databases · {selected.users.length}{' '}
									users · {selected.associations.length} application associations
								</p>
								<p>
									Stopping or restarting affects all dependent applications.
									Deletion requires an empty, stopped instance and retains its
									persistent storage.
								</p>
								<div className="flex gap-2 mt-4">
									{(['stop', 'restart', 'delete'] as const).map((action) => (
										<Button
											key={action}
											variant="outline"
											disabled={busy}
											onClick={() => setConfirmation(action)}
										>
											{action}
										</Button>
									))}
								</div>
							</Card>
						</>
					)}
					{confirmation && (
						<Card title="Confirm operation">
							<p>
								This operation changes database service or data. Review dependencies
								before continuing.
							</p>
							<FieldsForm
								key={confirmation}
								fields={[
									{
										name: 'name',
										label: `Type ${confirmation === 'database' ? logical?.name : confirmation.startsWith('user:') ? selected.users.find((u) => u.id === confirmation.slice(5))?.username : selected.name} to confirm`,
										required: true,
									},
								]}
								initial={{ name: '' }}
								submit="Confirm operation"
								successMessage="Operation queued."
								onSave={async (v) => {
									if (confirmation === 'database' && logical) {
										if (v.name !== logical.name)
											throw Error('Database name does not match');
										unwrap(
											await mutateDatabase({
												data: {
													kind: 'delete_database',
													instanceId: selected.id,
													idempotencyKey: crypto.randomUUID(),
													databaseId: logical.id,
													confirmName: v.name,
													acknowledgeNoBackup: true,
												},
											}),
										);
									} else if (confirmation.startsWith('user:')) {
										const id = confirmation.slice(5),
											account = selected.users.find((u) => u.id === id);
										if (v.name !== account?.username)
											throw Error('Username does not match');
										unwrap(
											await mutateDatabase({
												data: {
													kind: 'delete_user',
													instanceId: selected.id,
													idempotencyKey: crypto.randomUUID(),
													userId: id,
													confirmName: v.name!,
												},
											}),
										);
									} else if (confirmation.startsWith('reveal:')) {
										if (v.name !== selected.name)
											throw Error('Instance name does not match');
										const result = unwrap(
											await revealDatabasePassword({
												data: {
													userId: confirmation.slice(7),
													reason: 'Administrator requested application connection credentials',
												},
											}),
										);
										setRevealed(result.password);
									} else if (confirmation.startsWith('rotate:')) {
										if (v.name !== selected.name)
											throw Error('Instance name does not match');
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
										if (v.name !== selected.name)
											throw Error('Instance name does not match');
										if (
											!(await command(
												confirmation as 'stop' | 'restart' | 'delete',
												true,
											))
										)
											throw Error(
												'Operation was not queued. Review the error above.',
											);
									}
									setConfirmation('');
									await client.invalidateQueries({ queryKey: key });
								}}
							/>
							<Button variant="outline" onClick={() => setConfirmation('')}>
								Cancel
							</Button>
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
				title="Deploy database instance"
				description="Persistent storage and private networking. No public database ports."
			/>
			{overview.error && <p role="alert">{overview.error.message}</p>}
			{!suggestedName || overview.isPending ? (
				<p role="status">Loading enrolled servers…</p>
			) : (
				<FieldsForm
					fields={[
						{ name: 'name', label: 'Display name', required: true },
						{ name: 'engine', label: 'Engine', options: ['mariadb', 'postgres'] },
						{
							name: 'serverId',
							label: 'Target server',
							required: true,
							options: [
								{ value: '', label: 'Choose a server' },
								...servers.map((r) => ({
									value: r.server.id,
									label: r.server.name,
								})),
							],
						},
						{
							name: 'cpu',
							label: 'CPU cores',
							type: 'number',
							required: true,
							min: 0.1,
							max: 32,
						},
						{
							name: 'memory',
							label: 'Memory (MiB)',
							type: 'number',
							required: true,
							min: 256,
							max: 65536,
						},
						{
							name: 'connections',
							label: 'Maximum connections',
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
					submit="Deploy instance"
					successMessage="Deployment queued."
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
				title="Create database"
				description={`Step ${step} of 3 · Multiple databases share an existing instance.`}
			/>
			{(error || query.error) && <p role="alert">{error || query.error?.message}</p>}
			{step === 1 && (
				<Card title="Engine and instance">
					<Field
						name="engine"
						label="Engine"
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
						label="Instance"
						options={[
							{ value: '', label: 'Select a ready instance' },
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
							<NavLink href="/databases/instances/new">Deploy a new instance</NavLink>
						</Button>
						<Button disabled={!instanceId} onClick={() => setStep(2)}>
							Next
						</Button>
					</div>
				</Card>
			)}
			{step === 2 && selected && (
				<Card title="Database configuration">
					<Field
						name="name"
						label="Database name"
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
							label="Owner role"
							value={ownerId}
							onChange={setOwnerId}
							options={[
								{ value: '', label: 'Select an existing owner' },
								...selected.users
									.filter((u) => u.status === 'active')
									.map((u) => ({ value: u.id, label: u.username })),
							]}
						/>
					)}
					<p>
						Create dedicated users on the instance page. Assign database permissions
						after creation.
					</p>
					<Button variant="outline" onClick={() => setStep(1)}>
						Back
					</Button>
					<Button
						disabled={!name || (engine === 'postgres' && !ownerId)}
						onClick={() => setStep(3)}
					>
						Review
					</Button>
				</Card>
			)}
			{step === 3 && selected && (
				<Card title="Review">
					<p>
						{engine} · {selected.name} · {selected.serverName} · {name}
					</p>
					<p>Private access. No automatic application credential injection.</p>
					<Button
						variant="outline"
						disabled={busy || submitted}
						onClick={() => setStep(2)}
					>
						Back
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
									setError(
										e instanceof Error
											? e.message
											: 'Unable to create database',
									);
								} finally {
									setBusy(false);
								}
							})();
						}}
					>
						Create database
					</Button>
					{submitted && (
						<>
							<p role="status">Provisioning queued. Follow actual progress below.</p>
							<OperationPanel serverId={selected.serverId} resourceId={selected.id} />
							<NavLink href={`/databases/instances/${selected.id}`}>
								View instance
							</NavLink>
						</>
					)}
				</Card>
			)}
		</>
	);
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
					if (!userId) throw Error('Select an application user');
					await onSave(userId, databasePermissionsSchema.parse(policy));
					setMessage('Custom permission change queued.');
				} catch (cause) {
					setError(
						cause instanceof Error ? cause.message : 'Permission change unavailable',
					);
				} finally {
					setBusy(false);
				}
			}}
		>
			<Field
				name="custom-user"
				label="Custom permission user"
				value={userId}
				onChange={setUserId}
				options={[
					{ value: '', label: 'Select a user' },
					...users.map((u) => ({ value: u.id, label: u.username })),
				]}
			/>
			{Object.entries(available)
				.filter(([name]) => name !== 'engine' && name !== 'database_owner')
				.map(([name, values]) => {
					const current = (policy as unknown as Record<string, unknown>)[name];
					const label = name.replaceAll('_', ' ');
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
			<p className="text-sm">
				Applying this selection replaces this user's recorded permissions for this database.
				Database ownership is managed separately. Future PostgreSQL grants apply to the
				recorded owner's objects in the public schema.
			</p>
			{error && <p role="alert">{error}</p>}
			{message && <p role="status">{message}</p>}
			<Button type="submit" disabled={busy || !userId}>
				Apply custom permissions
			</Button>
		</form>
	);
}
