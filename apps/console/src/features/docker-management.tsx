import { containerConfigSchema, type DockerAction } from '@syscraft/api-contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
	Card,
	DataTable,
	Modal,
	NavLink,
	PageHeader,
	Tabs,
	translateStatus,
} from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Textarea } from '@/components/ui/textarea';
import { formatBytes, formatDateTime } from '@/lib/format';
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
import * as m from '@/paraglide/messages';

function dockerActionLabel(action: string): string {
	switch (action) {
		case 'container_start':
			return m.docker_action_start();
		case 'container_stop':
			return m.docker_action_stop();
		case 'container_restart':
			return m.docker_action_restart();
		case 'container_delete':
			return m.docker_action_delete();
		case 'container_resources':
			return m.docker_action_resources();
		default:
			return action.replaceAll('_', ' ');
	}
}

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
		<Card title={m.docker_ops_title()}>
			{reconciliation.error && <p role="alert">{reconciliation.error.message}</p>}
			{cancellation.error && <p role="alert">{cancellation.error.message}</p>}
			{query.error && <p role="alert">{query.error.message}</p>}
			{query.isPending && <p role="status">{m.docker_ops_loading()}</p>}
			{rows.length === 0 && !query.isPending ? (
				<p>{m.docker_ops_empty()}</p>
			) : (
				<div className="space-y-4">
					{rows.map((op) => (
						<div key={op.id} className="border-b border-border pb-3 text-sm">
							<div className="flex justify-between gap-3">
								<strong>
									{op.resourceName} · {op.type.replaceAll('_', ' ')}
								</strong>
								<span>
									{m.docker_ops_status_progress({
										status: translateStatus(op.status),
										progress: String(op.progress),
									})}
								</span>
							</div>
							<progress
								aria-label={m.docker_ops_progress_aria({ type: op.type })}
								className="w-full mt-2"
								value={op.progress}
								max={100}
							/>
							<p className="text-xs text-muted-foreground">
								{m.docker_ops_meta({
									time: formatDateTime(op.createdAt),
									actor: op.actorName ?? op.requestedBy,
									server: op.serverName ?? op.serverId,
								})}
							</p>
							{op.failedStep && (
								<p role="alert">
									{m.docker_ops_failed_step({
										step: op.failedStep.replaceAll('_', ' '),
									})}
								</p>
							)}
							{op.safeMessage && <p role="alert">{op.safeMessage}</p>}
							{op.steps?.length > 0 && (
								<ul className="text-xs mt-2">
									{op.steps.map((step) => (
										<li key={step}>
											{m.docker_ops_completed_step({
												step: step.replaceAll('_', ' '),
											})}
										</li>
									))}
								</ul>
							)}
							{op.status === 'Pending' && (
								<Button
									variant="outline"
									disabled={cancellation.isPending}
									onClick={() => cancellation.mutate(op.id)}
								>
									{m.docker_ops_cancel_queued()}
								</Button>
							)}
							{op.manualIntervention && (
								<p role="alert">{m.docker_ops_manual_inspection()}</p>
							)}
							{op.manualIntervention && (
								<Button
									variant="outline"
									disabled={reconciliation.isPending}
									onClick={() => reconciliation.mutate(op.id)}
								>
									{op.type === 'database_instance_deploy'
										? m.docker_ops_resume_db_deploy()
										: op.type === 'database_rotate_password'
											? m.docker_ops_resume_db_rotate()
											: op.type === 'database_permissions'
												? m.docker_ops_resume_db_perms()
												: m.docker_ops_recheck_state()}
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
		<NavLink href={`/containers/${serverId}~${item.dockerId}`}>
			{m.docker_ops_view_container()}
		</NavLink>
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
		<Card title={owned ? m.docker_lifecycle_managed() : m.docker_lifecycle_external()}>
			{ownership.error && <p role="alert">{m.docker_lifecycle_ownership_error()}</p>}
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
								{dockerActionLabel(action)}
							</Button>
						))}
					</div>
					<p className="text-xs text-muted-foreground mt-3">
						{m.docker_lifecycle_delete_note()}
					</p>
					<LimitsForm
						onSave={(limits) => setConfirm({ action: 'container_resources', limits })}
					/>
				</>
			) : (
				<p className="text-sm text-muted-foreground">
					{m.docker_lifecycle_external_note()}
				</p>
			)}
			{confirm && (
				<div
					role="dialog"
					aria-modal="true"
					aria-label={m.docker_confirm_dialog_aria()}
					className="mt-4 rounded-lg border border-border p-4"
				>
					<h3>{m.docker_confirm_title({ action: dockerActionLabel(confirm.action) })}</h3>
					<p className="text-sm my-3">
						{m.docker_confirm_body({ id: dockerId.slice(0, 12) })}
					</p>
					<Button
						disabled={mutation.isPending}
						onClick={() => {
							mutation.mutate(confirm);
							setConfirm(null);
						}}
					>
						{m.common_confirm_operation()}
					</Button>
					<Button variant="outline" onClick={() => setConfirm(null)}>
						{m.common_cancel()}
					</Button>
				</div>
			)}
			{mutation.error && <p role="alert">{mutation.error.message}</p>}
			{mutation.data && <p role="status">{m.docker_lifecycle_queued()}</p>}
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
				{m.docker_limits_cpu()}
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
				{m.docker_limits_memory()}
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
			<Button variant="outline">{m.docker_limits_update()}</Button>
			<p className="w-full text-xs text-muted-foreground">
				{m.docker_limits_recreation_note()}
			</p>
		</form>
	);
}
export function DeployContainer() {
	const steps = [
		m.docker_step_server_image(),
		m.docker_step_ports_env(),
		m.docker_step_storage_networks(),
		m.docker_step_limits_health(),
		m.docker_step_review(),
	];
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
						if (i < 1) throw new Error(m.docker_deploy_env_error());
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
						if (at < 1) throw new Error(m.docker_deploy_labels_error());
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
			<PageHeader title={m.docker_deploy_title()} description={m.docker_deploy_desc()} />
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
								{m.docker_deploy_target_server()}
								<SearchableSelect
									value={serverId}
									onChange={(e) => setServerId(e.target.value)}
									aria-label={m.docker_deploy_target_server()}
								>
									<option value="">{m.docker_deploy_select_server()}</option>
									{infrastructure.data?.servers.map((s) => (
										<option
											key={s.server.id}
											value={s.server.id}
											disabled={s.docker.state !== 'available'}
										>
											{m.docker_deploy_server_state({
												name: s.server.name,
												state: translateStatus(s.docker.state),
											})}
										</option>
									))}
								</SearchableSelect>
							</label>
							{field(m.docker_deploy_container_name(), name, setName, 'my-app')}
							{field(m.docker_deploy_image_ref(), image, setImage, 'nginx:alpine')}
							<p className="text-xs text-muted-foreground">
								{m.docker_deploy_image_note()}
							</p>
						</>
					)}
					{step === 1 && (
						<>
							{field(m.docker_deploy_ports(), ports, setPorts, '8080:80/tcp', true)}
							<p className="text-xs">{m.docker_deploy_ports_note()}</p>
							{field(
								m.docker_deploy_env(),
								environment,
								setEnvironment,
								'KEY=value',
								true,
							)}
							<p className="text-xs text-muted-foreground">
								{m.docker_deploy_env_note()}
							</p>
							{field(
								m.docker_deploy_command(),
								command,
								setCommand,
								m.docker_deploy_command_placeholder(),
								true,
							)}
						</>
					)}
					{step === 2 && (
						<>
							<h3>{m.docker_deploy_volumes()}</h3>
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
														aria-label={m.docker_deploy_mount_path_aria(
															{ name: volume.name },
														)}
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
														{m.docker_deploy_read_only()}
													</label>
												</>
											)}
										</div>
									);
								})}
							<h3>{m.docker_deploy_networks()}</h3>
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
								{m.docker_deploy_storage_note()}
							</p>
						</>
					)}
					{step === 3 && (
						<>
							{field(m.docker_limits_cpu(), cpu, setCpu)}
							{field(m.docker_deploy_memory_limit(), memory, setMemory)}
							<label className="block text-sm">
								{m.docker_deploy_restart_policy()}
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
								m.docker_deploy_health_cmd(),
								health,
								setHealth,
								m.docker_deploy_health_placeholder(),
								true,
							)}
							{field(
								m.docker_deploy_labels(),
								labels,
								setLabels,
								m.docker_deploy_labels_placeholder(),
								true,
							)}
						</>
					)}
					{step === 4 && (
						<>
							<h3 className="font-semibold">
								{m.docker_deploy_review_heading({
									name,
									server: target?.server.name ?? '',
								})}
							</h3>
							<dl className="text-sm space-y-2">
								<div>{m.docker_deploy_review_image({ image })}</div>
								<div>{m.docker_deploy_review_resources({ cpu, memory })}</div>
								<div>
									{m.docker_deploy_review_ports({
										ports: ports || m.common_none(),
									})}
								</div>
								<div>
									{m.docker_deploy_review_env({
										count: String(
											environment.split('\n').filter(Boolean).length,
										),
									})}
								</div>
								<div>
									{m.docker_deploy_review_storage({
										mounts: String(mounts.length),
										networks: String(networks.length),
									})}
								</div>
								<div>{m.docker_deploy_review_restart({ restart })}</div>
							</dl>
							<p className="text-sm">{m.docker_deploy_review_note()}</p>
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
							{m.common_back()}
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
										setError(m.docker_deploy_validation_error());
										return;
									}
								}
								setStep(step + 1);
							}}
						>
							{m.common_continue()}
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
									setError(m.docker_deploy_invalid_error());
								}
							}}
						>
							{mutation.isPending
								? m.common_queuing()
								: mutation.data
									? m.docker_deploy_queued()
									: m.docker_deploy_title()}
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
				throw new Error(m.docker_bulk_error({ count: String(failures.length) }));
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
					ownershipKind: owned ? 'managed' : 'external',
					ownership: owned ? m.docker_ownership_managed() : m.docker_ownership_external(),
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
			(ownershipFilter === 'all' || r.ownershipKind === ownershipFilter) &&
			(stateFilter === 'all' || r.state === stateFilter),
	);
	return (
		<>
			<PageHeader title={m.docker_list_title()} description={m.docker_list_desc()}>
				<Button asChild>
					<NavLink href="/containers/new">{m.docker_deploy_title()}</NavLink>
				</Button>
			</PageHeader>
			<DockerSections />
			{query.isPending && <p role="status">{m.docker_list_loading()}</p>}
			{query.error && <p role="alert">{query.error.message}</p>}
			{query.data?.servers
				.filter((h) => h.docker.state !== 'available')
				.map((h) => (
					<p key={h.server.id} role="alert">
						{m.docker_list_unavailable({ server: h.server.name })}
					</p>
				))}
			<DataTable
				rows={filtered}
				columns={[
					{
						key: 'name',
						label: m.docker_col_container(),
						value: (r) => r.name,
						render: (r) => <NavLink href={`/containers/${r.id}`}>{r.name}</NavLink>,
					},
					{ key: 'image', label: m.docker_col_image(), value: (r) => r.image },
					{
						key: 'state',
						label: m.docker_col_state(),
						value: (r) => translateStatus(r.state),
					},
					{
						key: 'health',
						label: m.docker_col_health(),
						value: (r) =>
							r.health ? translateStatus(r.health) : m.docker_not_reported(),
					},
					{ key: 'server', label: m.docker_col_server(), value: (r) => r.server },
					{
						key: 'ownership',
						label: m.docker_col_ownership(),
						value: (r) => r.ownership,
					},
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
						label: dockerActionLabel(action),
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
								{m.docker_bulk_action({ action: dockerActionLabel(action) })}
							</Button>
						))}
					</div>
				)}
				filter={
					<div className="flex flex-wrap gap-2">
						<SearchableSelect
							aria-label={m.docker_filter_server_aria()}
							value={serverFilter}
							onChange={(e) => setServerFilter(e.target.value)}
						>
							<option value="all">{m.docker_filter_all_servers()}</option>
							{query.data?.servers.map((h) => (
								<option key={h.server.id} value={h.server.id}>
									{h.server.name}
								</option>
							))}
						</SearchableSelect>
						<SearchableSelect
							aria-label={m.docker_filter_ownership_aria()}
							value={ownershipFilter}
							onChange={(e) => setOwnershipFilter(e.target.value)}
						>
							<option value="all">{m.docker_filter_all_ownership()}</option>
							<option value="managed">{m.docker_ownership_managed()}</option>
							<option value="external">{m.docker_ownership_external()}</option>
						</SearchableSelect>
						<SearchableSelect
							aria-label={m.docker_filter_state_aria()}
							value={stateFilter}
							onChange={(e) => setStateFilter(e.target.value)}
						>
							<option value="all">{m.docker_filter_all_states()}</option>
							{[...new Set(rows.map((r) => r.state))].map((v) => (
								<option key={v} value={v}>
									{translateStatus(v)}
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
				title={
					confirmation
						? m.docker_confirm_title({ action: dockerActionLabel(confirmation.action) })
						: ''
				}
				description={
					confirmation
						? m.docker_confirm_bulk_desc({ count: String(confirmation.rows.length) })
						: undefined
				}
			>
				{confirmation && (
					<div className="flex gap-2">
						<Button disabled={mutation.isPending} onClick={() => mutation.mutate()}>
							{m.common_confirm_operation()}
						</Button>
						<Button variant="outline" onClick={() => setConfirmation(null)}>
							{m.common_cancel()}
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
			label={m.docker_sections_aria()}
			active={active}
			items={[
				{ label: m.nav_containers(), href: '/containers' },
				{ label: m.nav_images(), href: '/containers/images' },
				{ label: m.nav_volumes(), href: '/containers/volumes' },
				{ label: m.nav_networks(), href: '/containers/networks' },
			]}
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
				ownership: owned ? m.docker_ownership_managed() : m.docker_ownership_external(),
			};
		}) ?? [];
	const kindTitle =
		kind === 'images'
			? m.nav_images()
			: kind === 'volumes'
				? m.nav_volumes()
				: m.nav_networks();
	return (
		<>
			<PageHeader title={kindTitle} description={m.docker_inventory_desc()} />
			<DockerSections active={`/containers/${kind}`} />
			<label className="block text-sm mb-5">
				{m.docker_col_server()}
				<SearchableSelect
					value={serverId}
					onChange={(e) => setServer(e.target.value)}
					aria-label={m.docker_inventory_server_aria()}
				>
					{hosts.data?.servers.map((h) => (
						<option key={h.server.id} value={h.server.id}>
							{h.server.name}
						</option>
					))}
				</SearchableSelect>
			</label>
			{inventory.isPending && serverId && <p role="status">{m.docker_inventory_loading()}</p>}
			{inventory.error && <p role="alert">{inventory.error.message}</p>}
			<Card
				title={
					kind === 'images'
						? m.docker_inventory_pull_image()
						: kind === 'volumes'
							? m.docker_inventory_create_volume()
							: m.docker_inventory_create_network()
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
						{kind === 'images'
							? m.docker_deploy_image_ref()
							: m.docker_inventory_resource_name()}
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
							{m.docker_inventory_registry_cred()}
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
							? m.common_queuing()
							: kind === 'images'
								? m.docker_inventory_pull_image()
								: m.docker_inventory_create()}
					</Button>
				</form>
				<p className="text-xs text-muted-foreground mt-3">
					{kind === 'images'
						? m.docker_inventory_hint_images()
						: kind === 'networks'
							? m.docker_inventory_hint_networks()
							: m.docker_inventory_hint_volumes()}
				</p>
				{mutation.error && <p role="alert">{mutation.error.message}</p>}
				{mutation.data && <p role="status">{m.common_operation_queued()}</p>}
			</Card>
			<DataTable
				rows={rows}
				columns={[
					{
						key: 'name',
						label: m.docker_inventory_col_name(),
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
						label:
							kind === 'images'
								? m.docker_inventory_col_size()
								: m.docker_inventory_col_driver(),
						value: (r) =>
							kind === 'images'
								? formatBytes(r.size ?? 0, { unit: 'MiB' })
								: (r.driver ?? m.docker_inventory_unknown_driver()),
					},
					{
						key: 'usage',
						label: m.docker_inventory_col_usage(),
						value: (r) =>
							m.docker_inventory_containers_count({
								count: String(r.containers.length),
							}),
					},
					{
						key: 'ownership',
						label: m.docker_col_ownership(),
						value: (r) => r.ownership,
					},
				]}
				actions={(r) => [
					{ label: m.docker_inventory_inspect(), onClick: () => setExpanded(r.id) },
					{
						label: m.docker_inventory_delete(),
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
								<div>{m.docker_inventory_detail_id({ id: r.id })}</div>
								<div>
									{m.docker_inventory_detail_created({
										created: r.created ?? m.common_unavailable(),
									})}
								</div>
								{r.tags.length > 0 && (
									<div>
										{m.docker_inventory_detail_tags({
											tags: r.tags.join(', '),
										})}
									</div>
								)}
								{r.mountpoint && (
									<div>
										{m.docker_inventory_detail_mountpoint({
											mountpoint: r.mountpoint,
										})}
									</div>
								)}
								{r.subnets.length > 0 && (
									<div>
										{m.docker_inventory_detail_subnets({
											subnets: r.subnets.join(', '),
										})}
									</div>
								)}
								<div>
									{m.docker_inventory_detail_ownership({
										ownership: r.ownership,
									})}
								</div>
								<div>
									{m.docker_inventory_detail_containers()}{' '}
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
										: m.docker_inventory_unused()}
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
				title={
					confirmation ? m.docker_inventory_delete_title({ name: confirmation.name }) : ''
				}
				description={
					kind === 'volumes'
						? m.docker_inventory_delete_volume_desc()
						: m.docker_inventory_delete_desc()
				}
			>
				{confirmation && (
					<div className="flex gap-2">
						<Button disabled={deletion.isPending} onClick={() => deletion.mutate()}>
							{m.docker_inventory_confirm_delete()}
						</Button>
						<Button variant="outline" onClick={() => setConfirmation(null)}>
							{m.common_cancel()}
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
			<h3>{m.docker_network_attachment_title()}</h3>
			<SearchableSelect
				aria-label={m.docker_network_managed_container_aria()}
				value={container}
				onChange={(e) => setContainer(e.target.value)}
			>
				<option value="">{m.docker_network_select_container()}</option>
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
				{m.common_connect()}
			</Button>
			<Button
				variant="outline"
				disabled={!container || mutation.isPending}
				onClick={() => setConfirmation('network_disconnect')}
			>
				{m.common_disconnect()}
			</Button>
			{confirmation && (
				<div role="dialog" aria-modal="true" aria-label={m.docker_network_confirm_aria()}>
					<p>{m.docker_network_confirm_desc()}</p>
					<Button
						onClick={() => {
							mutation.mutate({
								action: confirmation,
								container_resource_id: container,
							});
							setConfirmation(null);
						}}
					>
						{m.common_confirm_operation()}
					</Button>
					<Button variant="outline" onClick={() => setConfirmation(null)}>
						{m.common_cancel()}
					</Button>
				</div>
			)}
			{mutation.error && <p role="alert">{mutation.error.message}</p>}
		</div>
	);
}
