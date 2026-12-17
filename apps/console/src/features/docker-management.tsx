import { containerConfigSchema, type DockerAction } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Card, DataTable, Modal, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Textarea } from '@/components/ui/textarea';
import { formatBytes } from '@/lib/format';
import {
	cancelDockerOperation,
	getDockerInventory,
	getDockerOperations,
	getDockerOwnership,
	getInfrastructure,
	reconcileDockerOperation,
	submitDockerOperation,
} from '@/lib/infrastructure.functions';
import { keys, unwrap } from '@/lib/providers';

export function useOwnership(serverId?: string) {
	return useQuery({
		queryKey: ['docker-ownership', serverId],
		queryFn: async () => unwrap(await getDockerOwnership({ data: { serverId } })),
		refetchInterval: 5000,
	});
}
export function OperationPanel({
	serverId,
	resourceId,
	onSettled,
}: {
	serverId?: string;
	resourceId?: string;
	onSettled?: () => void;
}) {
	const client = useQueryClient();
	const query = useQuery({
		queryKey: ['docker-operations', serverId],
		queryFn: async () => unwrap(await getDockerOperations({ data: { serverId } })),
		refetchInterval: 2000,
	});
	const rows = (query.data ?? []).filter((r) => !resourceId || r.resourceId === resourceId);
	const completed = rows
		.filter((r) => ['Succeeded', 'Failed', 'Cancelled', 'Interrupted'].includes(r.status))
		.map((r) => `${r.id}:${r.status}`)
		.join(',');
	useEffect(() => {
		if (completed) onSettled?.();
	}, [completed, onSettled]);

	const refreshDockerCaches = async () => {
		await Promise.all([
			query.refetch(),
			client.invalidateQueries({ queryKey: keys.dockerOperations }),
			client.invalidateQueries({ queryKey: keys.dockerOwnership }),
			client.invalidateQueries({ queryKey: keys.dockerInventory }),
			client.invalidateQueries({ queryKey: keys.overview }),
		]);
	};

	const cancellation = useMutation({
		mutationFn: async (id: string) => unwrap(await cancelDockerOperation({ data: id })),
		onSuccess: refreshDockerCaches,
	});
	const reconciliation = useMutation({
		mutationFn: async (id: string) => unwrap(await reconcileDockerOperation({ data: id })),
		onSuccess: refreshDockerCaches,
	});
	return (
		<Card title="Infrastructure operations">
			{reconciliation.error && <p role="alert">{reconciliation.error.message}</p>}
			{cancellation.error && <p role="alert">{cancellation.error.message}</p>}
			{query.error && <p role="alert">{query.error.message}</p>}
			{query.isPending && <p role="status">Loading operations…</p>}
			{rows.length === 0 && !query.isPending ? (
				<p>No operations yet.</p>
			) : (
				<div className="space-y-4">
					{rows.map((op) => (
						<div key={op.id} className="border-b border-border pb-3 text-sm">
							<div className="flex justify-between gap-3">
								<strong>
									{op.resourceName} · {op.type.replaceAll('_', ' ')}
								</strong>
								<span>
									{op.status} · {op.progress}%
								</span>
							</div>
							<progress
								aria-label={`${op.type} progress`}
								className="w-full mt-2"
								value={op.progress}
								max={100}
							/>
							<p className="text-xs text-muted-foreground">
								{new Date(op.createdAt).toLocaleString()} · Actor{' '}
								{op.actorName ?? op.requestedBy} · Server{' '}
								{op.serverName ?? op.serverId}
							</p>
							{op.failedStep && (
								<p role="alert">
									Failed step: {op.failedStep.replaceAll('_', ' ')}
								</p>
							)}
							{op.safeMessage && <p role="alert">{op.safeMessage}</p>}
							{op.steps?.length > 0 && (
								<ul className="text-xs mt-2">
									{op.steps.map((step) => (
										<li key={step}>Completed: {step.replaceAll('_', ' ')}</li>
									))}
								</ul>
							)}
							{op.status === 'Pending' && (
								<Button
									variant="outline"
									disabled={cancellation.isPending}
									onClick={() => cancellation.mutate(op.id)}
								>
									Cancel queued operation
								</Button>
							)}
							{op.manualIntervention && (
								<p role="alert">
									Manual inspection required. Any partially created resource has
									been preserved.
								</p>
							)}
							{op.manualIntervention && (
								<Button
									variant="outline"
									disabled={reconciliation.isPending}
									onClick={() => reconciliation.mutate(op.id)}
								>
									{op.type === 'database_instance_deploy'
										? 'Resume instance deployment'
										: op.type === 'database_rotate_password'
											? 'Resume credential rotation'
											: op.type === 'database_permissions'
												? 'Reapply database permissions'
												: 'Recheck actual state'}
								</Button>
							)}
							{op.status === 'Succeeded' && op.resourceType === 'container' && (
								<ContainerResult
									resourceId={op.resourceId}
									serverId={op.serverId}
								/>
							)}
						</div>
					))}
				</div>
			)}
		</Card>
	);
}
function ContainerResult({ resourceId, serverId }: { resourceId: string; serverId: string }) {
	const owned = useOwnership(serverId);
	const item = owned.data?.find((r) => r.id === resourceId);
	return item?.dockerId ? (
		<NavLink href={`/containers/${serverId}~${item.dockerId}`}>View container</NavLink>
	) : null;
}
export function useDockerAction(serverId: string, resourceId?: string) {
	const client = useQueryClient();
	return useMutation({
		mutationFn: async (request: DockerAction) => {
			try {
				return unwrap(
					await submitDockerOperation({
						data: {
							serverId,
							resourceId,
							idempotencyKey: crypto.randomUUID(),
							request,
						},
					}),
				);
			} finally {
				if (request.action === 'container_create') {
					request.config.environment = {};
					request.config.command = [];
					request.config.healthcheck = [];
				}
			}
		},
		gcTime: 0,
		onSuccess: async () => {
			await client.invalidateQueries({ queryKey: ['docker-operations'] });
			await client.invalidateQueries({ queryKey: ['docker-ownership'] });
		},
		retry: false,
	});
}
export function LifecycleControls({
	serverId,
	dockerId,
	running,
	labels,
}: {
	serverId: string;
	dockerId: string;
	running: boolean;
	labels: Record<string, string>;
}) {
	const ownership = useOwnership(serverId),
		owned = ownership.data?.find(
			(r) =>
				r.kind === 'container' &&
				r.dockerId === dockerId &&
				labels['io.syscraft.managed'] === 'true' &&
				labels['io.syscraft.resource-id'] === r.id &&
				labels['io.syscraft.project-id'] === r.projectId,
		);
	const mutation = useDockerAction(serverId, owned?.id);
	const [confirm, setConfirm] = useState<DockerAction | null>(null);
	return (
		<Card title={owned ? 'SysCraft-managed container' : 'External container · read only'}>
			{ownership.error && (
				<p role="alert">Unable to verify ownership. Changes are disabled.</p>
			)}
			{owned ? (
				<>
					<div className="flex flex-wrap gap-2">
						{(
							[
								'container_start',
								'container_stop',
								'container_restart',
								'container_delete',
							] as const
						).map((action) => (
							<Button
								key={action}
								variant="outline"
								disabled={
									mutation.isPending ||
									(action === 'container_start' && running) ||
									(action === 'container_stop' && !running) ||
									(action === 'container_delete' && running)
								}
								onClick={() => setConfirm({ action })}
							>
								{action.split('_')[1]}
							</Button>
						))}
					</div>
					<p className="text-xs text-muted-foreground mt-3">
						Stop before deleting. Volumes are preserved. Running does not imply healthy.
					</p>
					<LimitsForm
						onSave={(limits) => setConfirm({ action: 'container_resources', limits })}
					/>
				</>
			) : (
				<p className="text-sm text-muted-foreground">
					Only containers created by SysCraft can be changed. Existing resources are never
					automatically adopted.
				</p>
			)}
			{confirm && (
				<div
					role="dialog"
					aria-modal="true"
					aria-label="Confirm container operation"
					className="mt-4 rounded-lg border border-border p-4"
				>
					<h3>Confirm {confirm.action.replaceAll('_', ' ')}</h3>
					<p className="text-sm my-3">
						Target container {dockerId.slice(0, 12)} on the selected server. This may
						cause downtime. Persistent volumes will be preserved.
					</p>
					<Button
						disabled={mutation.isPending}
						onClick={() => {
							mutation.mutate(confirm);
							setConfirm(null);
						}}
					>
						Confirm operation
					</Button>
					<Button variant="outline" onClick={() => setConfirm(null)}>
						Cancel
					</Button>
				</div>
			)}
			{mutation.error && <p role="alert">{mutation.error.message}</p>}
			{mutation.data && <p role="status">Operation queued. Follow its progress below.</p>}
		</Card>
	);
}
function LimitsForm({
	onSave,
}: {
	onSave: (limits: { nano_cpus: number; memory_bytes: number }) => void;
}) {
	const [cpu, setCpu] = useState('1'),
		[memory, setMemory] = useState('256');
	return (
		<form
			className="mt-4 flex flex-wrap items-end gap-3"
			onSubmit={(e) => {
				e.preventDefault();
				onSave({
					nano_cpus: Math.round(Number(cpu) * 1e9),
					memory_bytes: Number(memory) * 1024 * 1024,
				});
			}}
		>
			<label className="text-sm">
				CPU cores
				<Input
					className="block"
					type="number"
					min="0.01"
					max="256"
					step="0.01"
					value={cpu}
					onChange={(e) => setCpu(e.target.value)}
					required
				/>
			</label>
			<label className="text-sm">
				Memory MiB
				<Input
					className="block"
					type="number"
					min="6"
					max="1048576"
					value={memory}
					onChange={(e) => setMemory(e.target.value)}
					required
				/>
			</label>
			<Button variant="outline">Update runtime limits</Button>
			<p className="w-full text-xs text-muted-foreground">
				Image, ports, environment, command and mounts require recreation. Automatic
				recreation is deferred.
			</p>
		</form>
	);
}
const steps = [
	'Server & image',
	'Ports & environment',
	'Storage & networks',
	'Limits & health',
	'Review',
];
export function DeployContainer() {
	const infrastructure = useQuery({
		queryKey: ['infrastructure', 'overview'],
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const [serverId, setServerId] = useState(''),
		[step, setStep] = useState(0),
		[name, setName] = useState(''),
		[image, setImage] = useState(''),
		[ports, setPorts] = useState(''),
		[environment, setEnvironment] = useState(''),
		[command, setCommand] = useState(''),
		[cpu, setCpu] = useState('1'),
		[memory, setMemory] = useState('256'),
		[health, setHealth] = useState(''),
		[labels, setLabels] = useState(''),
		[restart, setRestart] = useState('unless-stopped'),
		[mounts, setMounts] = useState<
			{ resource_id: string; destination: string; read_only: boolean }[]
		>([]),
		[networks, setNetworks] = useState<string[]>([]),
		[error, setError] = useState('');
	const ownership = useOwnership(serverId || undefined),
		mutation = useDockerAction(serverId);
	const target = infrastructure.data?.servers.find((s) => s.server.id === serverId);
	function config() {
		return containerConfigSchema.parse({
			name,
			image,
			command: command ? command.split('\n') : [],
			environment: Object.fromEntries(
				environment
					.split('\n')
					.filter(Boolean)
					.map((line) => {
						const i = line.indexOf('=');
						if (i < 1) throw new Error('Environment must use KEY=value, one per line.');
						return [line.slice(0, i), line.slice(i + 1)];
					}),
			),
			ports: ports
				.split('\n')
				.filter(Boolean)
				.map((line) => {
					const [mapping, protocol = 'tcp'] = line.split('/');
					const [host, container] = mapping!.split(':');
					return { host: Number(host), container: Number(container), protocol };
				}),
			mounts,
			networks,
			restart_policy: restart,
			limits: {
				nano_cpus: Math.round(Number(cpu) * 1e9),
				memory_bytes: Number(memory) * 1024 * 1024,
			},
			healthcheck: health ? health.split('\n') : [],
			labels: Object.fromEntries(
				labels
					.split('\n')
					.filter(Boolean)
					.map((line) => {
						const at = line.indexOf('=');
						if (at < 1) throw new Error('Labels require KEY=value');
						return [line.slice(0, at), line.slice(at + 1)];
					}),
			),
		});
	}
	const field = (
		label: string,
		value: string,
		set: (value: string) => void,
		placeholder = '',
		multiline = false,
	) => (
		<label className="block text-sm space-y-2">
			<span>{label}</span>
			{multiline ? (
				<Textarea
					className="font-mono w-full min-h-24"
					value={value}
					placeholder={placeholder}
					onChange={(e) => set(e.target.value)}
				/>
			) : (
				<Input
					className="w-full"
					value={value}
					placeholder={placeholder}
					onChange={(e) => set(e.target.value)}
				/>
			)}
		</label>
	);
	return (
		<>
			<PageHeader
				title="Deploy container"
				description="Create a SysCraft-managed container on a registered server."
			/>
			<Card>
				<ol className="flex flex-wrap gap-4 text-sm mb-6">
					{steps.map((label, i) => (
						<li
							key={label}
							aria-current={i === step ? 'step' : undefined}
							className={i === step ? 'font-semibold' : 'text-muted-foreground'}
						>
							{i + 1}. {label}
						</li>
					))}
				</ol>
				<div className="space-y-4">
					{step === 0 && (
						<>
							<label className="block text-sm">
								Target server
								<SearchableSelect
									value={serverId}
									onChange={(e) => setServerId(e.target.value)}
									aria-label="Target server"
								>
									<option value="">Select server</option>
									{infrastructure.data?.servers.map((s) => (
										<option
											key={s.server.id}
											value={s.server.id}
											disabled={s.docker.state !== 'available'}
										>
											{s.server.name} · Docker {s.docker.state}
										</option>
									))}
								</SearchableSelect>
							</label>
							{field('Container name', name, setName, 'my-app')}
							{field('Image reference', image, setImage, 'nginx:alpine')}
							<p className="text-xs text-muted-foreground">
								The resolved image identity is recorded at deployment.
							</p>
						</>
					)}
					{step === 1 && (
						<>
							{field('Published ports', ports, setPorts, '8080:80/tcp', true)}
							<p className="text-xs">
								One host:container/protocol per line. Published ports listen on all
								host interfaces.
							</p>
							{field(
								'Environment variables',
								environment,
								setEnvironment,
								'KEY=value',
								true,
							)}
							<p className="text-xs text-muted-foreground">
								Docker environment variables are visible to host administrators and
								are not a secure secret store. Values are encrypted while queued and
								redacted from read responses.
							</p>
							{field(
								'Command and arguments',
								command,
								setCommand,
								'One argument per line',
								true,
							)}
						</>
					)}
					{step === 2 && (
						<>
							<h3>Persistent volumes</h3>
							{(ownership.data ?? [])
								.filter(
									(r) =>
										r.serverId === serverId &&
										r.kind === 'volume' &&
										r.dockerId,
								)
								.map((volume) => {
									const mount = mounts.find((m) => m.resource_id === volume.id);
									return (
										<div key={volume.id} className="flex gap-3 items-center">
											<label>
												<Input
													type="checkbox"
													checked={!!mount}
													onChange={(e) =>
														setMounts(
															e.target.checked
																? [
																		...mounts,
																		{
																			resource_id: volume.id,
																			destination: '/data',
																			read_only: false,
																		},
																	]
																: mounts.filter(
																		(m) =>
																			m.resource_id !==
																			volume.id,
																	),
														)
													}
												/>{' '}
												{volume.name}
											</label>
											{mount && (
												<>
													<Input
														aria-label={`Mount path ${volume.name}`}
														value={mount.destination}
														onChange={(e) =>
															setMounts(
																mounts.map((m) =>
																	m.resource_id === volume.id
																		? {
																				...m,
																				destination:
																					e.target.value,
																			}
																		: m,
																),
															)
														}
													/>
													<label>
														<Input
															type="checkbox"
															checked={mount.read_only}
															onChange={(e) =>
																setMounts(
																	mounts.map((m) =>
																		m.resource_id === volume.id
																			? {
																					...m,
																					read_only:
																						e.target
																							.checked,
																				}
																			: m,
																	),
																)
															}
														/>{' '}
														Read only
													</label>
												</>
											)}
										</div>
									);
								})}
							<h3>Bridge networks</h3>
							{(ownership.data ?? [])
								.filter(
									(r) =>
										r.serverId === serverId &&
										r.kind === 'network' &&
										r.dockerId,
								)
								.map((net) => (
									<label key={net.id} className="block">
										<Input
											type="checkbox"
											checked={networks.includes(net.id)}
											onChange={(e) =>
												setNetworks(
													e.target.checked
														? [...networks, net.id]
														: networks.filter((id) => id !== net.id),
												)
											}
										/>{' '}
										{net.name}
									</label>
								))}
							<p className="text-sm text-muted-foreground">
								Only verified SysCraft-managed volumes and networks are offered.
								Create them from the storage sections first. Host filesystem mounts
								are disabled.
							</p>
						</>
					)}
					{step === 3 && (
						<>
							{field('CPU cores', cpu, setCpu)}
							{field('Memory limit (MiB)', memory, setMemory)}
							<label className="block text-sm">
								Restart policy
								<SearchableSelect
									value={restart}
									onChange={(e) => setRestart(e.target.value)}
								>
									{['no', 'always', 'unless-stopped', 'on-failure'].map((v) => (
										<option key={v} value={v}>
											{v}
										</option>
									))}
								</SearchableSelect>
							</label>
							{field(
								'Health command and arguments',
								health,
								setHealth,
								'One argument per line (no shell)',
								true,
							)}
							{field(
								'Labels',
								labels,
								setLabels,
								'key=value (io.syscraft.* is reserved)',
								true,
							)}
						</>
					)}
					{step === 4 && (
						<>
							<h3 className="font-semibold">
								Deploy {name} on {target?.server.name}
							</h3>
							<dl className="text-sm space-y-2">
								<div>Image: {image}</div>
								<div>
									CPU: {cpu} cores · Memory: {memory} MiB
								</div>
								<div>Ports: {ports || 'None'}</div>
								<div>
									Environment: {environment.split('\n').filter(Boolean).length}{' '}
									variables (values hidden)
								</div>
								<div>
									{mounts.length} persistent volumes · {networks.length} managed
									networks
								</div>
								<div>Restart: {restart}</div>
							</dl>
							<p className="text-sm">
								A running result confirms startup; health is measured separately.
								Existing resources are preserved on failure and may require manual
								inspection.
							</p>
						</>
					)}
				</div>
				{error && (
					<p role="alert" className="mt-4">
						{error}
					</p>
				)}
				{mutation.error && <p role="alert">{mutation.error.message}</p>}
				<div className="flex gap-3 mt-6">
					{step > 0 && (
						<Button
							variant="outline"
							disabled={mutation.isPending}
							onClick={() => setStep(step - 1)}
						>
							Back
						</Button>
					)}
					{step < 4 ? (
						<Button
							disabled={!serverId || !name || !image}
							onClick={() => {
								setError('');
								if (step === 3) {
									try {
										config();
									} catch {
										setError(
											'Check the configuration, port syntax, resource limits and mount paths.',
										);
										return;
									}
								}
								setStep(step + 1);
							}}
						>
							Continue
						</Button>
					) : (
						<Button
							disabled={mutation.isPending || !!mutation.data}
							onClick={() => {
								try {
									const parsed = config();
									mutation.mutate(
										{ action: 'container_create', config: parsed },
										{
											onSuccess: () => {
												setEnvironment('');
												setCommand('');
												setHealth('');
											},
										},
									);
								} catch {
									setError('Invalid configuration. Review the previous steps.');
								}
							}}
						>
							{mutation.isPending
								? 'Queuing…'
								: mutation.data
									? 'Deployment queued'
									: 'Deploy container'}
						</Button>
					)}
				</div>
			</Card>
			{mutation.data && (
				<OperationPanel serverId={serverId} resourceId={mutation.data.resourceId} />
			)}
		</>
	);
}

export function ManagedContainerList() {
	const client = useQueryClient();
	const query = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
		refetchInterval: 5000,
	});
	const ownership = useOwnership(),
		[serverFilter, setServerFilter] = useState('all'),
		[ownershipFilter, setOwnershipFilter] = useState('all'),
		[stateFilter, setStateFilter] = useState('all');
	const [confirmation, setConfirmation] = useState<{
		rows: { serverId: string; resourceId: string }[];
		action: 'container_start' | 'container_stop' | 'container_restart' | 'container_delete';
	} | null>(null);
	const mutation = useMutation({
		mutationFn: async () => {
			if (!confirmation) return;
			const results = await Promise.allSettled(
				confirmation.rows.map((row) =>
					submitDockerOperation({
						data: {
							serverId: row.serverId,
							resourceId: row.resourceId,
							idempotencyKey: crypto.randomUUID(),
							request: { action: confirmation.action },
						},
					}).then(unwrap),
				),
			);
			const failures = results.filter((r) => r.status === 'rejected');
			setConfirmation(null);
			if (failures.length)
				throw new Error(
					`${failures.length} operation(s) could not be queued. Check the operation history.`,
				);
		},
		onSettled: async () => {
			await Promise.all([
				client.invalidateQueries({ queryKey: keys.dockerOperations }),
				client.invalidateQueries({ queryKey: keys.dockerOwnership }),
				client.invalidateQueries({ queryKey: keys.overview }),
			]);
		},
	});
	const rows =
		query.data?.servers.flatMap((host) =>
			host.docker.containers.map((c) => {
				const owned = ownership.data?.find(
					(o) =>
						o.serverId === host.server.id &&
						o.dockerId === c.id &&
						o.kind === 'container' &&
						o.id === c.labels['io.syscraft.resource-id'] &&
						o.projectId === c.labels['io.syscraft.project-id'] &&
						c.labels['io.syscraft.managed'] === 'true',
				);
				return {
					...c,
					id: `${host.server.id}~${c.id}`,
					server: host.server.name,
					serverId: host.server.id,
					ownership: owned ? 'SysCraft-managed' : 'External',
					resourceId: owned?.id,
				};
			}),
		) ?? [];
	const queue = (ids: string[], action: NonNullable<typeof confirmation>['action']) => {
		const selected = rows.filter((r) => ids.includes(r.id) && r.resourceId);
		if (selected.length)
			setConfirmation({
				rows: selected.map((r) => ({ serverId: r.serverId, resourceId: r.resourceId! })),
				action,
			});
	};
	const filtered = rows.filter(
		(r) =>
			(serverFilter === 'all' || r.serverId === serverFilter) &&
			(ownershipFilter === 'all' || r.ownership === ownershipFilter) &&
			(stateFilter === 'all' || r.state === stateFilter),
	);
	return (
		<>
			<PageHeader
				title="Containers"
				description="Manage verified SysCraft resources across your servers."
			>
				<Button asChild>
					<NavLink href="/containers/new">Deploy container</NavLink>
				</Button>
			</PageHeader>
			<DockerSections />
			{query.isPending && <p role="status">Loading containers…</p>}
			{query.error && <p role="alert">{query.error.message}</p>}
			{query.data?.servers
				.filter((h) => h.docker.state !== 'available')
				.map((h) => (
					<p key={h.server.id} role="alert">
						{h.server.name}: Docker unavailable
					</p>
				))}
			<DataTable
				rows={filtered}
				columns={[
					{
						key: 'name',
						label: 'Container',
						value: (r) => r.name,
						render: (r) => <NavLink href={`/containers/${r.id}`}>{r.name}</NavLink>,
					},
					{ key: 'image', label: 'Image', value: (r) => r.image },
					{ key: 'state', label: 'State', value: (r) => r.state },
					{ key: 'health', label: 'Health', value: (r) => r.health ?? 'Not reported' },
					{ key: 'server', label: 'Server', value: (r) => r.server },
					{ key: 'ownership', label: 'Ownership', value: (r) => r.ownership },
				]}
				actions={(row) =>
					(
						[
							'container_start',
							'container_stop',
							'container_restart',
							'container_delete',
						] as const
					).map((action) => ({
						label: action.split('_')[1]!,
						disabled:
							!row.resourceId ||
							(action === 'container_delete' && row.state === 'running'),
						danger: action === 'container_delete',
						onClick: () => queue([row.id], action),
					}))
				}
				bulk={(ids) => (
					<div className="flex flex-wrap gap-2">
						{(
							[
								'container_start',
								'container_stop',
								'container_restart',
								'container_delete',
							] as const
						).map((action) => (
							<Button
								key={action}
								variant="outline"
								disabled={
									!ids.some((id) => rows.find((r) => r.id === id)?.resourceId)
								}
								onClick={() => queue(ids, action)}
							>
								{action.split('_')[1]} managed selection
							</Button>
						))}
					</div>
				)}
				filter={
					<div className="flex flex-wrap gap-2">
						<SearchableSelect
							aria-label="Server filter"
							value={serverFilter}
							onChange={(e) => setServerFilter(e.target.value)}
						>
							<option value="all">All servers</option>
							{query.data?.servers.map((h) => (
								<option key={h.server.id} value={h.server.id}>
									{h.server.name}
								</option>
							))}
						</SearchableSelect>
						<SearchableSelect
							aria-label="Ownership filter"
							value={ownershipFilter}
							onChange={(e) => setOwnershipFilter(e.target.value)}
						>
							{['all', 'SysCraft-managed', 'External'].map((v) => (
								<option key={v} value={v}>
									{v === 'all' ? 'All ownership' : v}
								</option>
							))}
						</SearchableSelect>
						<SearchableSelect
							aria-label="State filter"
							value={stateFilter}
							onChange={(e) => setStateFilter(e.target.value)}
						>
							{['all', ...new Set(rows.map((r) => r.state))].map((v) => (
								<option key={v} value={v}>
									{v === 'all' ? 'All states' : v}
								</option>
							))}
						</SearchableSelect>
					</div>
				}
			/>
			<Modal
				open={Boolean(confirmation)}
				onOpenChange={(open) => {
					if (!open) setConfirmation(null);
				}}
				title={confirmation ? `Confirm ${confirmation.action.replaceAll('_', ' ')}` : ''}
				description={
					confirmation
						? `${confirmation.rows.length} SysCraft-managed resource(s). External resources are excluded. Stop containers before deletion. Volumes are preserved.`
						: undefined
				}
			>
				{confirmation && (
					<div className="flex gap-2">
						<Button disabled={mutation.isPending} onClick={() => mutation.mutate()}>
							Confirm operation
						</Button>
						<Button variant="outline" onClick={() => setConfirmation(null)}>
							Cancel
						</Button>
					</div>
				)}
			</Modal>
			{mutation.error && <p role="alert">{mutation.error.message}</p>}
			<OperationPanel />
		</>
	);
}
export function DockerSections({ active = '/containers' }: { active?: string }) {
	return (
		<Tabs
			label="Docker sections"
			active={active}
			items={['containers', 'images', 'volumes', 'networks'].map((section) => ({
				label: section[0]!.toUpperCase() + section.slice(1),
				href: section === 'containers' ? '/containers' : `/containers/${section}`,
			}))}
		/>
	);
}

export function DockerInventory({ kind }: { kind: 'images' | 'volumes' | 'networks' }) {
	const client = useQueryClient();
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	const hosts = useQuery({
		queryKey: keys.overview,
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const [selectedServer, setServer] = useState(''),
		serverId = selectedServer || hosts.data?.servers[0]?.server.id || '';
	const inventory = useQuery({
		queryKey: ['docker-inventory', serverId, kind],
		queryFn: async () => unwrap(await getDockerInventory({ data: { serverId, kind } })),
		enabled: !!serverId,
		refetchInterval: 5000,
	});
	const ownership = useOwnership(serverId),
		mutation = useDockerAction(serverId),
		[name, setName] = useState(''),
		[credential, setCredential] = useState(''),
		[confirmation, setConfirmation] = useState<{ id: string; name: string } | null>(null),
		[expanded, setExpanded] = useState<string | null>(null);
	const deletion = useMutation({
		mutationFn: async () => {
			if (!confirmation) return;
			const result = unwrap(
				await submitDockerOperation({
					data: {
						serverId,
						resourceId: confirmation.id,
						idempotencyKey: crypto.randomUUID(),
						request: {
							action:
								kind === 'images'
									? 'image_delete'
									: kind === 'volumes'
										? 'volume_delete'
										: 'network_delete',
						},
					},
				}),
			);
			setConfirmation(null);
			return result;
		},
		onSuccess: async () => {
			await Promise.all([
				client.invalidateQueries({ queryKey: keys.dockerOperations }),
				client.invalidateQueries({ queryKey: keys.dockerOwnership }),
				client.invalidateQueries({ queryKey: keys.dockerInventory }),
				client.invalidateQueries({ queryKey: keys.overview }),
			]);
		},
	});
	const rows =
		inventory.data?.items.map((item) => {
			const owned = ownership.data?.find(
				(r) =>
					r.dockerId === item.id &&
					r.kind === item.kind &&
					(item.kind === 'image' ||
						(item.labels['io.syscraft.managed'] === 'true' &&
							item.labels['io.syscraft.resource-id'] === r.id &&
							item.labels['io.syscraft.project-id'] === r.projectId)),
			);
			return {
				...item,
				resourceId: owned?.id,
				ownership: owned ? 'SysCraft-managed' : 'External',
			};
		}) ?? [];
	return (
		<>
			<PageHeader
				title={kind[0]!.toUpperCase() + kind.slice(1)}
				description="Inspect Docker resources. Only unused SysCraft-managed resources can be deleted."
			/>
			<DockerSections active={`/containers/${kind}`} />
			<label className="block text-sm mb-5">
				Server
				<SearchableSelect
					value={serverId}
					onChange={(e) => setServer(e.target.value)}
					aria-label="Resource server"
				>
					{hosts.data?.servers.map((h) => (
						<option key={h.server.id} value={h.server.id}>
							{h.server.name}
						</option>
					))}
				</SearchableSelect>
			</label>
			{inventory.isPending && serverId && <p role="status">Loading resources…</p>}
			{inventory.error && <p role="alert">{inventory.error.message}</p>}
			<Card
				title={
					kind === 'images'
						? 'Pull image'
						: kind === 'volumes'
							? 'Create persistent volume'
							: 'Create bridge network'
				}
			>
				<form
					method="post"
					className="flex flex-wrap gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						mutation.mutate(
							kind === 'images'
								? {
										action: 'image_pull',
										reference: name,
										credential_ref: credential || null,
									}
								: kind === 'volumes'
									? { action: 'volume_create', name }
									: { action: 'network_create', name },
						);
					}}
				>
					<label className="text-sm">
						{kind === 'images' ? 'Image reference' : 'Resource name'}
						<Input
							className="block"
							disabled={!ready}
							required
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</label>
					{kind === 'images' && (
						<label className="text-sm">
							Registry credential reference (optional)
							<Input
								className="block"
								disabled={!ready}
								value={credential}
								onChange={(e) => setCredential(e.target.value)}
							/>
						</label>
					)}
					<Button disabled={!ready || !serverId || mutation.isPending}>
						{mutation.isPending
							? 'Queuing…'
							: kind === 'images'
								? 'Pull image'
								: 'Create'}
					</Button>
				</form>
				<p className="text-xs text-muted-foreground mt-3">
					{kind === 'images'
						? 'Credentials are configured privately on the agent by the operator. Existing local images remain external. No pruning is performed.'
						: kind === 'networks'
							? 'Only bridge networks with Docker-managed IP address allocation are supported. Docker default networks are protected.'
							: 'Volumes use the local driver. Host paths and driver options are disabled. Container deletion never deletes volumes.'}
				</p>
				{mutation.error && <p role="alert">{mutation.error.message}</p>}
				{mutation.data && <p role="status">Operation queued.</p>}
			</Card>
			<DataTable
				rows={rows}
				columns={[
					{
						key: 'name',
						label: 'Name / repository',
						value: (r) => r.name,
						render: (r) => (
							<Button
								type="button"
								variant="ghost"
								className="h-auto p-0 font-normal text-accent-text hover:bg-transparent hover:underline"
								onClick={() => setExpanded(expanded === r.id ? null : r.id)}
							>
								{r.name}
							</Button>
						),
					},
					{
						key: 'driver',
						label: kind === 'images' ? 'Size' : 'Driver',
						value: (r) =>
							kind === 'images'
								? formatBytes(r.size ?? 0, { unit: 'MiB' })
								: (r.driver ?? 'Unknown'),
					},
					{
						key: 'usage',
						label: 'Usage',
						value: (r) => `${r.containers.length} containers`,
					},
					{ key: 'ownership', label: 'Ownership', value: (r) => r.ownership },
				]}
				actions={(r) => [
					{ label: 'Inspect', onClick: () => setExpanded(r.id) },
					{
						label: 'Delete',
						danger: true,
						disabled: !r.resourceId || r.containers.length > 0,
						onClick: () => setConfirmation({ id: r.resourceId!, name: r.name }),
					},
				]}
			/>
			{expanded &&
				rows
					.filter((r) => r.id === expanded)
					.map((r) => (
						<Card key={r.id} title={r.name}>
							<dl className="text-sm space-y-2">
								<div>Docker identity: {r.id}</div>
								<div>Created: {r.created ?? 'Unavailable'}</div>
								{r.tags.length > 0 && <div>Tags: {r.tags.join(', ')}</div>}
								{r.mountpoint && <div>Mount point metadata: {r.mountpoint}</div>}
								{r.subnets.length > 0 && <div>Subnets: {r.subnets.join(', ')}</div>}
								<div>Ownership: {r.ownership}</div>
								<div>
									Containers:{' '}
									{r.containers.length
										? r.containers.map((id) => (
												<NavLink
													key={id}
													href={`/containers/${serverId}~${id}`}
													className="block"
												>
													{id.slice(0, 12)}
												</NavLink>
											))
										: 'Unused'}
								</div>
							</dl>
							{kind === 'networks' && r.resourceId && (
								<NetworkAttachment serverId={serverId} resourceId={r.resourceId} />
							)}
						</Card>
					))}
			<Modal
				open={Boolean(confirmation)}
				onOpenChange={(open) => {
					if (!open) setConfirmation(null);
				}}
				title={confirmation ? `Delete ${confirmation.name}?` : ''}
				description={`This permanently removes this unused SysCraft-managed resource.${kind === 'volumes' ? ' All data in the volume will be lost.' : ''} The agent rechecks ownership and usage before deleting.`}
			>
				{confirmation && (
					<div className="flex gap-2">
						<Button disabled={deletion.isPending} onClick={() => deletion.mutate()}>
							Confirm deletion
						</Button>
						<Button variant="outline" onClick={() => setConfirmation(null)}>
							Cancel
						</Button>
					</div>
				)}
			</Modal>
			{deletion.error && <p role="alert">{deletion.error.message}</p>}
			<OperationPanel serverId={serverId || undefined} />
		</>
	);
}
function NetworkAttachment({ serverId, resourceId }: { serverId: string; resourceId: string }) {
	const ownership = useOwnership(serverId),
		mutation = useDockerAction(serverId, resourceId),
		[container, setContainer] = useState(''),
		[confirmation, setConfirmation] = useState<'network_connect' | 'network_disconnect' | null>(
			null,
		);
	return (
		<div className="mt-4 space-y-3">
			<h3>Container attachment</h3>
			<SearchableSelect
				aria-label="Managed container"
				value={container}
				onChange={(e) => setContainer(e.target.value)}
			>
				<option value="">Select managed container</option>
				{ownership.data
					?.filter((r) => r.kind === 'container' && r.dockerId)
					.map((r) => (
						<option key={r.id} value={r.id}>
							{r.name}
						</option>
					))}
			</SearchableSelect>
			<Button
				variant="outline"
				disabled={!container || mutation.isPending}
				onClick={() => setConfirmation('network_connect')}
			>
				Connect
			</Button>
			<Button
				variant="outline"
				disabled={!container || mutation.isPending}
				onClick={() => setConfirmation('network_disconnect')}
			>
				Disconnect
			</Button>
			{confirmation && (
				<div role="dialog" aria-modal="true" aria-label="Confirm network attachment">
					<p>
						This changes connectivity for the selected managed container and may
						interrupt traffic.
					</p>
					<Button
						onClick={() => {
							mutation.mutate({
								action: confirmation,
								container_resource_id: container,
							});
							setConfirmation(null);
						}}
					>
						Confirm operation
					</Button>
					<Button variant="outline" onClick={() => setConfirmation(null)}>
						Cancel
					</Button>
				</div>
			)}
			{mutation.error && <p role="alert">{mutation.error.message}</p>}
		</div>
	);
}
