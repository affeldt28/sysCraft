import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Card, DataTable, Metric, NavLink, translateStatus } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import {
	assignServerGroupMember,
	cancelFleetOperationAction,
	createAgentEnrollmentToken,
	createServerGroup,
	deleteServerGroup,
	evaluateWorkloadPlacement,
	getAgentEnrollmentTokens,
	getFleetOperations,
	getFleetOverview,
	getServerCredentialStatus,
	removeServerGroupMember,
	renameServerGroup,
	revokeAgentEnrollmentToken,
	revokeServerCredential,
	rotateServerCredential,
	runFleetOperation,
	updateServerLabels,
} from '@/lib/fleet.functions';
import { formatBytes, formatDateTime } from '@/lib/format';
import { unwrap } from '@/lib/providers';
import { m } from '@/paraglide/messages';
import { getLocale } from '@/paraglide/runtime';

function formatGiB(bytes: number | null | undefined) {
	return formatBytes(bytes, { unit: 'GiB' });
}

function parseLabelLines(raw: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const line of raw.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const idx = trimmed.indexOf('=');
		if (idx <= 0 || idx === trimmed.length - 1) {
			throw new Error(m.fleet_invalid_label({ line: trimmed }));
		}
		result[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
	}
	return result;
}

export function FleetSummaryMetrics() {
	const query = useQuery({
		queryKey: ['fleet', 'overview'],
		queryFn: async () => unwrap(await getFleetOverview()),
		refetchInterval: 30000,
	});
	if (!query.data) return null;
	const { totals, measuredAt } = query.data;
	const versionSummary = Object.entries(totals.agentVersions)
		.map(([version, count]) => `${version} (${count})`)
		.join(', ');
	return (
		<section className="space-y-4">
			<div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-5">
				<Metric
					label={m.fleet_metric_status()}
					value={m.fleet_metric_status_value({
						online: totals.online,
						total: totals.servers,
					})}
					detail={m.fleet_metric_status_detail({
						offline: totals.offline,
						degraded: totals.degraded,
						stale: totals.stale,
						unknown: totals.unknown,
					})}
				/>
				<Metric
					label={m.fleet_metric_cpu()}
					value={
						totals.cpuCores == null
							? m.common_unavailable()
							: m.fleet_metric_cpu_value({ cores: totals.cpuCores })
					}
					detail={m.fleet_metric_cpu_detail({
						reported: totals.cpuReportedServers,
						total: totals.servers,
					})}
				/>
				<Metric
					label={m.fleet_metric_memory()}
					value={formatGiB(totals.memoryAvailableBytes)}
					detail={
						totals.memoryTotalBytes == null
							? m.fleet_metric_no_memory()
							: m.fleet_metric_of_total({
									total: formatGiB(totals.memoryTotalBytes),
									reported: totals.memoryReportedServers,
									servers: totals.servers,
								})
					}
				/>
				<Metric
					label={m.fleet_metric_storage()}
					value={formatGiB(totals.diskAvailableBytes)}
					detail={
						totals.diskTotalBytes == null
							? m.fleet_metric_no_storage()
							: m.fleet_metric_of_total({
									total: formatGiB(totals.diskTotalBytes),
									reported: totals.diskReportedServers,
									servers: totals.servers,
								})
					}
				/>
				<Metric
					label={m.fleet_metric_containers()}
					value={
						totals.runningContainers == null
							? m.common_unavailable()
							: totals.runningContainers
					}
					detail={m.fleet_metric_containers_detail({
						reported: totals.containersReportedServers,
						servers: totals.servers,
					})}
				/>
				<Metric
					label={m.fleet_metric_workloads()}
					value={m.fleet_metric_workloads_value({
						websites: totals.websites,
						databases: totals.databaseInstances,
					})}
					detail={m.fleet_metric_workloads_detail()}
				/>
				<Metric
					label={m.fleet_metric_backup_health()}
					value={m.fleet_metric_backup_healthy({ count: totals.healthyBackupServers })}
					detail={
						totals.degradedBackupServers > 0
							? m.fleet_metric_backup_degraded({
									count: totals.degradedBackupServers,
								})
							: m.fleet_metric_backup_ok()
					}
				/>
				<Metric
					label={m.fleet_metric_security_versions()}
					value={m.fleet_metric_managed_crowdsec({
						count: totals.managedSecurityServers,
					})}
					detail={versionSummary || m.fleet_metric_no_agent_versions()}
				/>
			</div>
			<p className="text-xs text-muted-foreground">
				{m.fleet_snapshot_note({
					time: new Date(measuredAt).toLocaleTimeString(getLocale()),
				})}
			</p>
		</section>
	);
}

export function FleetManagementPanels({
	selectedServers: controlledSelectedServers,
	showInventoryTable = true,
}: {
	selectedServers?: string[];
	showInventoryTable?: boolean;
} = {}) {
	const client = useQueryClient();
	const [groupFilter, setGroupFilter] = useState('');
	const [labelKeyFilter, setLabelKeyFilter] = useState('');
	const [labelValueFilter, setLabelValueFilter] = useState('');
	const [newGroupName, setNewGroupName] = useState('');
	const [newGroupDescription, setNewGroupDescription] = useState('');
	const [renameTargetId, setRenameTargetId] = useState('');
	const [renameValue, setRenameValue] = useState('');
	const [selectedServers, setSelectedServers] = useState<string[]>([]);
	const activeSelectedServers = controlledSelectedServers ?? selectedServers;
	const [fleetOpType, setFleetOpType] = useState<
		'reconcile_status' | 'rotate_credentials' | 'security_sync' | 'proxy_check'
	>('reconcile_status');
	const [rolloutStrategy, setRolloutStrategy] = useState<'staggered' | 'canary' | 'parallel'>(
		'staggered',
	);
	const [concurrencyLimit, setConcurrencyLimit] = useState(2);
	const [placementWorkload, setPlacementWorkload] = useState<
		'wordpress' | 'database' | 'container'
	>('wordpress');
	const [placementCpu, setPlacementCpu] = useState('1');
	const [placementMem, setPlacementMem] = useState('512');
	const [placementDisk, setPlacementDisk] = useState('1024');
	const [placementLabels, setPlacementLabels] = useState('');
	const [feedback, setFeedback] = useState<string | null>(null);

	const fleetQuery = useQuery({
		queryKey: ['fleet', 'overview', groupFilter, labelKeyFilter, labelValueFilter],
		queryFn: async () =>
			unwrap(
				await getFleetOverview({
					data: {
						...(groupFilter ? { groupId: groupFilter } : {}),
						...(labelKeyFilter.trim() ? { labelKey: labelKeyFilter.trim() } : {}),
						...(labelValueFilter.trim() ? { labelValue: labelValueFilter.trim() } : {}),
					},
				}),
			),
		refetchInterval: 30000,
	});

	const fleetOpsQuery = useQuery({
		queryKey: ['fleet', 'operations'],
		queryFn: async () => unwrap(await getFleetOperations()),
		refetchInterval: 15000,
	});

	const invalidateFleet = async () => {
		await client.invalidateQueries({ queryKey: ['fleet'] });
	};

	const createGroupMutation = useMutation({
		mutationFn: async () =>
			unwrap(
				await createServerGroup({
					data: { name: newGroupName.trim(), description: newGroupDescription.trim() },
				}),
			),
		onSuccess: async () => {
			setNewGroupName('');
			setNewGroupDescription('');
			setFeedback(m.fleet_feedback_group_created());
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const renameGroupMutation = useMutation({
		mutationFn: async () =>
			unwrap(
				await renameServerGroup({ data: { groupId: renameTargetId, name: renameValue } }),
			),
		onSuccess: async () => {
			setRenameTargetId('');
			setRenameValue('');
			setFeedback(m.fleet_feedback_group_renamed());
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const deleteGroupMutation = useMutation({
		mutationFn: async (groupId: string) => unwrap(await deleteServerGroup({ data: groupId })),
		onSuccess: async () => {
			setFeedback(m.fleet_feedback_group_deleted());
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const runFleetOpMutation = useMutation({
		mutationFn: async () =>
			unwrap(
				await runFleetOperation({
					data: {
						type: fleetOpType,
						serverIds: activeSelectedServers,
						rolloutStrategy,
						concurrencyLimit,
						idempotencyKey: crypto.randomUUID(),
					},
				}),
			),
		onSuccess: async (op) => {
			setFeedback(
				m.fleet_feedback_op_finished({
					type: op.type,
					status: translateStatus(op.status),
				}),
			);
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const cancelFleetOpMutation = useMutation({
		mutationFn: async (id: string) => unwrap(await cancelFleetOperationAction({ data: id })),
		onSuccess: async () => {
			setFeedback(m.fleet_feedback_op_cancelled());
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const placementMutation = useMutation({
		mutationFn: async () =>
			unwrap(
				await evaluateWorkloadPlacement({
					data: {
						mode: 'assisted',
						workloadType: placementWorkload,
						workloadName: `${placementWorkload}-candidate`,
						cpuCores: Number(placementCpu) || 1,
						memoryMib: Number(placementMem) || 512,
						storageMib: Number(placementDisk) || 0,
						labelSelectors: placementLabels.trim()
							? parseLabelLines(placementLabels)
							: {},
						...(groupFilter ? { groupId: groupFilter } : {}),
					},
				}),
			),
		onError: (err: Error) => setFeedback(err.message),
	});

	const fleet = fleetQuery.data;
	const groups = fleet?.groups ?? [];
	const servers = fleet?.servers ?? [];

	function toggleServer(id: string) {
		setSelectedServers((current) =>
			current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
		);
	}

	return (
		<div className="min-w-0 space-y-6">
			{feedback && (
				<p role="status" className="text-sm text-muted-foreground">
					{feedback}
				</p>
			)}

			<Card title={m.fleet_groups_title()} description={m.fleet_groups_desc()}>
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_filter_group()}
						</span>
						<NativeSelect
							aria-label={m.fleet_filter_group()}
							value={groupFilter}
							onChange={(e) => setGroupFilter(e.target.value)}
						>
							<option value="">{m.fleet_filter_all_groups()}</option>
							{groups.map((g) => (
								<option key={g.id} value={g.id}>
									{g.name} ({g.serverIds.length})
								</option>
							))}
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_filter_label_key()}
						</span>
						<Input
							className="w-full"
							aria-label={m.fleet_filter_label_key()}
							placeholder="environment"
							value={labelKeyFilter}
							onChange={(e) => setLabelKeyFilter(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_filter_label_value()}
						</span>
						<Input
							className="w-full"
							aria-label={m.fleet_filter_label_value()}
							placeholder="production"
							value={labelValueFilter}
							onChange={(e) => setLabelValueFilter(e.target.value)}
						/>
					</label>
				</div>

				<div className="flex flex-wrap gap-2 items-end border-t pt-4 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_new_group_name()}
						</span>
						<Input
							aria-label={m.fleet_new_group_name()}
							placeholder="eu-production"
							value={newGroupName}
							onChange={(e) => setNewGroupName(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_new_group_desc()}
						</span>
						<Input
							aria-label={m.fleet_new_group_desc_aria()}
							placeholder={m.fleet_new_group_desc_placeholder()}
							value={newGroupDescription}
							onChange={(e) => setNewGroupDescription(e.target.value)}
						/>
					</label>
					<Button
						disabled={!newGroupName.trim() || createGroupMutation.isPending}
						onClick={() => createGroupMutation.mutate()}
					>
						{m.fleet_create_group()}
					</Button>
				</div>

				{groups.length > 0 && (
					<div className="mt-4 space-y-2 border-t pt-4">
						{groups.map((group) => (
							<div
								key={group.id}
								className="flex flex-wrap items-center justify-between gap-2 text-sm border rounded-md p-2.5"
							>
								<div>
									<span className="font-medium">{group.name}</span>
									<span className="text-muted-foreground ml-2">
										{group.serverIds.length === 1
											? m.fleet_group_servers_one({
													count: group.serverIds.length,
												})
											: m.fleet_group_servers_other({
													count: group.serverIds.length,
												})}
										{group.description ? ` · ${group.description}` : ''}
									</span>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									{renameTargetId === group.id ? (
										<>
											<Input
												aria-label={m.fleet_rename_group_aria({
													name: group.name,
												})}
												value={renameValue}
												onChange={(e) => setRenameValue(e.target.value)}
												className="w-40"
											/>
											<Button
												disabled={
													!renameValue.trim() ||
													renameGroupMutation.isPending
												}
												onClick={() => renameGroupMutation.mutate()}
											>
												{m.fleet_save()}
											</Button>
											<Button
												variant="outline"
												onClick={() => setRenameTargetId('')}
											>
												{m.common_cancel()}
											</Button>
										</>
									) : (
										<Button
											variant="outline"
											onClick={() => {
												setRenameTargetId(group.id);
												setRenameValue(group.name);
											}}
										>
											{m.fleet_rename()}
										</Button>
									)}
									<Button
										variant="outline"
										disabled={
											group.serverIds.length > 0 ||
											deleteGroupMutation.isPending
										}
										onClick={() => deleteGroupMutation.mutate(group.id)}
									>
										{m.fleet_delete_empty()}
									</Button>
								</div>
							</div>
						))}
					</div>
				)}
			</Card>

			{showInventoryTable && (
				<Card title={m.fleet_inventory_title()} description={m.fleet_inventory_desc()}>
					<DataTable
						rows={servers}
						columns={[
							{
								key: 'select',
								label: m.fleet_col_select(),
								value: (row) =>
									activeSelectedServers.includes(row.id)
										? m.fleet_selected()
										: '',
								render: (row) => (
									<input
										type="checkbox"
										aria-label={m.fleet_select_server_aria({ name: row.name })}
										checked={activeSelectedServers.includes(row.id)}
										onChange={() => toggleServer(row.id)}
									/>
								),
							},
							{
								key: 'name',
								label: m.github_server_label(),
								value: (row) => row.name,
								render: (row) => (
									<NavLink href={`/servers/${row.id}`} className="font-medium">
										{row.name}
									</NavLink>
								),
							},
							{
								key: 'state',
								label: m.fleet_col_connection(),
								value: (row) => translateStatus(row.connectionState),
								render: (row) => <Badge status={row.connectionState} />,
							},
							{
								key: 'transport',
								label: m.fleet_col_transport(),
								value: (row) =>
									`${row.transportMode} · ${row.agentVersion ?? m.status_unknown()}`,
							},
							{
								key: 'capacity',
								label: m.fleet_col_capacity(),
								value: (row) =>
									row.telemetry.cpuCores == null
										? m.common_unavailable()
										: m.fleet_capacity_summary({
												cores: row.telemetry.cpuCores,
												memory: formatGiB(
													row.telemetry.memoryAvailableBytes,
												),
											}),
							},
							{
								key: 'labels',
								label: m.fleet_col_labels(),
								value: (row) =>
									Object.entries(row.labels)
										.map(([k, v]) => `${k}=${v}`)
										.join(', ') || m.status_none(),
							},
							{
								key: 'health',
								label: m.fleet_col_health(),
								value: (row) =>
									`${translateStatus(row.backupHealth)} / ${translateStatus(row.securityHealth)}`,
							},
						]}
					/>
				</Card>
			)}

			<Card title={m.fleet_ops_title()} description={m.fleet_ops_desc()}>
				{!showInventoryTable && activeSelectedServers.length === 0 && (
					<p className="mb-3 text-xs text-muted-foreground">
						{m.fleet_ops_select_hint()}
					</p>
				)}
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.packages_col_operation()}
						</span>
						<NativeSelect
							aria-label={m.fleet_ops_type_aria()}
							value={fleetOpType}
							onChange={(e) => setFleetOpType(e.target.value as typeof fleetOpType)}
						>
							<option value="reconcile_status">{m.fleet_op_reconcile()}</option>
							<option value="proxy_check">{m.fleet_op_proxy_check()}</option>
							<option value="security_sync">{m.fleet_op_security_sync()}</option>
							<option value="rotate_credentials">
								{m.fleet_op_rotate_credentials()}
							</option>
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_rollout_strategy()}
						</span>
						<NativeSelect
							aria-label={m.fleet_rollout_strategy()}
							value={rolloutStrategy}
							onChange={(e) =>
								setRolloutStrategy(e.target.value as typeof rolloutStrategy)
							}
						>
							<option value="staggered">{m.fleet_strategy_staggered()}</option>
							<option value="canary">{m.fleet_strategy_canary()}</option>
							<option value="parallel">{m.fleet_strategy_parallel()}</option>
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_concurrency_limit()}
						</span>
						<Input
							className="w-full"
							type="number"
							min={1}
							max={10}
							aria-label={m.fleet_concurrency_limit()}
							value={concurrencyLimit}
							onChange={(e) => setConcurrencyLimit(Number(e.target.value) || 1)}
						/>
					</label>
				</div>
				<Button
					disabled={activeSelectedServers.length === 0 || runFleetOpMutation.isPending}
					onClick={() => runFleetOpMutation.mutate()}
				>
					{activeSelectedServers.length === 1
						? m.fleet_run_selected_one({ count: activeSelectedServers.length })
						: m.fleet_run_selected_other({ count: activeSelectedServers.length })}
				</Button>

				{(fleetOpsQuery.data ?? []).length > 0 && (
					<div className="mt-5 space-y-3 border-t pt-4">
						{(fleetOpsQuery.data ?? []).map((op) => (
							<div key={op.id} className="border rounded-md p-3 space-y-2">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex items-center gap-2">
										<span className="font-medium text-sm">
											{op.type.replaceAll('_', ' ')}
										</span>
										<Badge status={op.status} />
										<span className="text-xs text-muted-foreground">
											{m.fleet_op_meta({
												strategy: op.rolloutStrategy,
												limit: op.concurrencyLimit,
											})}
										</span>
									</div>
									{['Pending', 'Running'].includes(op.status) && (
										<Button
											variant="outline"
											onClick={() => cancelFleetOpMutation.mutate(op.id)}
										>
											{m.fleet_cancel_remaining()}
										</Button>
									)}
								</div>
								<ul className="text-xs space-y-1 pl-3 border-l">
									{op.targets.map((target) => (
										<li
											key={target.id}
											className="flex flex-wrap items-center gap-2"
										>
											<span className="font-medium">{target.serverName}</span>
											<span>— {translateStatus(target.status)}</span>
											{target.safeMessage && (
												<span className="text-muted-foreground">
													({target.safeMessage})
												</span>
											)}
										</li>
									))}
								</ul>
							</div>
						))}
					</div>
				)}
			</Card>

			<Card title={m.fleet_placement_title()} description={m.fleet_placement_desc()}>
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_placement_workload()}
						</span>
						<NativeSelect
							aria-label={m.fleet_placement_workload_aria()}
							value={placementWorkload}
							onChange={(e) =>
								setPlacementWorkload(e.target.value as typeof placementWorkload)
							}
						>
							<option value="wordpress">{m.fleet_workload_wordpress()}</option>
							<option value="database">{m.fleet_workload_database()}</option>
							<option value="container">{m.fleet_workload_container()}</option>
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_placement_cpu()}
						</span>
						<Input
							className="w-full"
							type="number"
							step="0.5"
							min="0.5"
							value={placementCpu}
							onChange={(e) => setPlacementCpu(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_placement_memory()}
						</span>
						<Input
							className="w-full"
							type="number"
							min="64"
							value={placementMem}
							onChange={(e) => setPlacementMem(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">
							{m.fleet_placement_storage()}
						</span>
						<Input
							className="w-full"
							type="number"
							min="0"
							value={placementDisk}
							onChange={(e) => setPlacementDisk(e.target.value)}
						/>
					</label>
				</div>
				<label className="text-sm space-y-1 block mb-3">
					<span className="text-muted-foreground block">
						{m.fleet_placement_labels()}
					</span>
					<textarea
						rows={2}
						className="w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm font-mono"
						placeholder={'environment=production\nrole=wordpress'}
						value={placementLabels}
						onChange={(e) => setPlacementLabels(e.target.value)}
					/>
				</label>
				<Button
					variant="outline"
					disabled={placementMutation.isPending}
					onClick={() => placementMutation.mutate()}
				>
					{m.fleet_placement_evaluate()}
				</Button>
				{placementMutation.data && (
					<div className="mt-4 space-y-2 border-t pt-3 text-sm">
						<p className="font-medium">
							{placementMutation.data.recommendedServerId
								? m.fleet_placement_recommended({
										name:
											placementMutation.data.candidates.find(
												(c) =>
													c.serverId ===
													placementMutation.data?.recommendedServerId,
											)?.serverName ?? '',
									})
								: m.fleet_placement_none()}
						</p>
						{placementMutation.data.candidates.map((candidate) => (
							<div
								key={candidate.serverId}
								className="flex flex-wrap items-center justify-between gap-2 border rounded-md p-2 text-xs"
							>
								<div>
									<span className="font-medium">{candidate.serverName}</span>
									<span className="ml-2 text-muted-foreground">
										{candidate.eligible
											? m.fleet_placement_eligible({ score: candidate.score })
											: m.fleet_placement_ineligible()}
									</span>
								</div>
								<span className="text-muted-foreground">
									{candidate.reasons.join(' · ')}
								</span>
							</div>
						))}
					</div>
				)}
			</Card>
		</div>
	);
}

export function RemoteEnrollmentPanel({ reEnrollServerId }: { reEnrollServerId?: string }) {
	const client = useQueryClient();
	const [serverName, setServerName] = useState('');
	const [expectedHostname, setExpectedHostname] = useState('');
	const [groupId, setGroupId] = useState('');
	const [labelsText, setLabelsText] = useState('');
	const [expiresMinutes, setExpiresMinutes] = useState('15');
	const [issued, setIssued] = useState<{
		id: string;
		token: string;
		serverName: string;
		expiresAt: string;
	} | null>(null);
	const [error, setError] = useState<string | null>(null);

	const fleetQuery = useQuery({
		queryKey: ['fleet', 'overview'],
		queryFn: async () => unwrap(await getFleetOverview()),
	});
	const tokensQuery = useQuery({
		queryKey: ['fleet', 'enrollment-tokens'],
		queryFn: async () => unwrap(await getAgentEnrollmentTokens()),
	});

	const createMutation = useMutation({
		mutationFn: async () => {
			setError(null);
			const labels = labelsText.trim() ? parseLabelLines(labelsText) : {};
			return unwrap(
				await createAgentEnrollmentToken({
					data: {
						serverName: serverName.trim() || 'Remote Server',
						...(expectedHostname.trim()
							? { expectedHostname: expectedHostname.trim() }
							: {}),
						...(groupId ? { groupId } : {}),
						labels,
						expiresMinutes: Number(expiresMinutes) || 15,
						...(reEnrollServerId ? { reEnrollServerId } : {}),
					},
				}),
			);
		},
		onSuccess: async (data) => {
			setIssued(data);
			setServerName('');
			await client.invalidateQueries({ queryKey: ['fleet', 'enrollment-tokens'] });
		},
		onError: (err: Error) => setError(err.message),
	});

	const revokeMutation = useMutation({
		mutationFn: async (id: string) => unwrap(await revokeAgentEnrollmentToken({ data: id })),
		onSuccess: async () => {
			await client.invalidateQueries({ queryKey: ['fleet', 'enrollment-tokens'] });
		},
	});

	const origin =
		typeof window !== 'undefined' ? window.location.origin : 'https://console.example';

	return (
		<Card
			title={reEnrollServerId ? m.fleet_reenroll_title() : m.fleet_enroll_title()}
			description={m.fleet_enroll_desc()}
		>
			<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3 *:min-w-0">
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">
						{m.fleet_remote_display_name()}
					</span>
					<Input
						className="w-full"
						aria-label={m.fleet_remote_display_name_aria()}
						placeholder="eu-web-01"
						value={serverName}
						onChange={(e) => setServerName(e.target.value)}
					/>
				</label>
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">
						{m.fleet_expected_hostname()}
					</span>
					<Input
						className="w-full"
						aria-label={m.fleet_expected_hostname_aria()}
						placeholder="eu-web-01.internal"
						value={expectedHostname}
						onChange={(e) => setExpectedHostname(e.target.value)}
					/>
				</label>
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">{m.fleet_assign_group()}</span>
					<NativeSelect
						aria-label={m.fleet_assign_group_aria()}
						value={groupId}
						onChange={(e) => setGroupId(e.target.value)}
					>
						<option value="">{m.fleet_no_group()}</option>
						{(fleetQuery.data?.groups ?? []).map((g) => (
							<option key={g.id} value={g.id}>
								{g.name}
							</option>
						))}
					</NativeSelect>
				</label>
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">{m.fleet_token_lifetime()}</span>
					<Input
						className="w-full"
						type="number"
						min={5}
						max={60}
						aria-label={m.fleet_token_lifetime_aria()}
						value={expiresMinutes}
						onChange={(e) => setExpiresMinutes(e.target.value)}
					/>
				</label>
			</div>
			<label className="text-sm space-y-1 block mb-3">
				<span className="text-muted-foreground block">{m.fleet_initial_labels()}</span>
				<textarea
					rows={2}
					className="w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm font-mono"
					placeholder={'environment=production\nregion=eu-central'}
					value={labelsText}
					onChange={(e) => setLabelsText(e.target.value)}
				/>
			</label>
			{error && (
				<p role="alert" className="text-sm mb-3">
					{error}
				</p>
			)}
			<Button disabled={createMutation.isPending} onClick={() => createMutation.mutate()}>
				{m.fleet_generate_token()}
			</Button>

			{issued && (
				<div className="mt-4 border rounded-md p-3 space-y-2">
					<p className="text-sm font-medium">
						{m.fleet_token_generated({
							name: issued.serverName,
							expires: formatDateTime(issued.expiresAt),
						})}
					</p>
					<pre className="text-xs font-mono overflow-x-auto p-2 rounded bg-muted">
						{`SYSCRAFT_CONTROL_PLANE_URL="${origin}" \\\nSYSCRAFT_ENROLLMENT_TOKEN="${issued.token}" \\\n${reEnrollServerId ? 'SYSCRAFT_REENROLL=1 \\\n' : ''}syscraft-agent`}
					</pre>
				</div>
			)}

			{!reEnrollServerId && (tokensQuery.data ?? []).length > 0 && (
				<div className="mt-5 border-t pt-4">
					<h3 className="text-sm font-medium mb-2">{m.fleet_recent_tokens()}</h3>
					<DataTable
						rows={tokensQuery.data ?? []}
						columns={[
							{
								key: 'name',
								label: m.github_server_label(),
								value: (r) => r.serverName,
							},
							{
								key: 'status',
								label: 'Status',
								value: (r) => translateStatus(r.status),
								render: (r) => <Badge status={r.status} />,
							},
							{
								key: 'expires',
								label: m.fleet_col_expires(),
								value: (r) => formatDateTime(r.expiresAt),
							},
						]}
						actions={(row) =>
							row.status === 'active'
								? [
										{
											label: m.fleet_revoke(),
											onClick: () => revokeMutation.mutate(row.id),
										},
									]
								: []
						}
					/>
				</div>
			)}
		</Card>
	);
}

export function ServerFleetSettings({ serverId }: { serverId: string }) {
	const client = useQueryClient();
	const [labelsInput, setLabelsInput] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);

	const fleetQuery = useQuery({
		queryKey: ['fleet', 'overview'],
		queryFn: async () => unwrap(await getFleetOverview()),
	});
	const credQuery = useQuery({
		queryKey: ['fleet', 'credential', serverId],
		queryFn: async () => unwrap(await getServerCredentialStatus({ data: serverId })),
	});

	const serverInfo = fleetQuery.data?.servers.find((s) => s.id === serverId);
	const groups = fleetQuery.data?.groups ?? [];
	const currentLabelsText =
		labelsInput ??
		Object.entries(serverInfo?.labels ?? {})
			.map(([k, v]) => `${k}=${v}`)
			.join('\n');

	const saveLabelsMutation = useMutation({
		mutationFn: async () => {
			const parsed = parseLabelLines(currentLabelsText);
			return unwrap(await updateServerLabels({ data: { serverId, labels: parsed } }));
		},
		onSuccess: async () => {
			setMessage(m.fleet_labels_saved());
			setLabelsInput(null);
			await client.invalidateQueries({ queryKey: ['fleet'] });
		},
		onError: (err: Error) => setMessage(err.message),
	});

	const toggleGroupMutation = useMutation({
		mutationFn: async ({ groupId, assigned }: { groupId: string; assigned: boolean }) =>
			assigned
				? unwrap(await removeServerGroupMember({ data: { groupId, serverId } }))
				: unwrap(await assignServerGroupMember({ data: { groupId, serverId } })),
		onSuccess: async () => {
			setMessage(m.fleet_group_membership_updated());
			await client.invalidateQueries({ queryKey: ['fleet'] });
		},
		onError: (err: Error) => setMessage(err.message),
	});

	const rotateMutation = useMutation({
		mutationFn: async () => unwrap(await rotateServerCredential({ data: serverId })),
		onSuccess: async (res) => {
			setMessage(m.fleet_rotation_queued({ fingerprint: res.tokenFingerprint }));
			await client.invalidateQueries({ queryKey: ['fleet'] });
		},
		onError: (err: Error) => setMessage(err.message),
	});

	const revokeMutation = useMutation({
		mutationFn: async () => unwrap(await revokeServerCredential({ data: serverId })),
		onSuccess: async () => {
			setMessage(m.fleet_credential_revoked());
			await client.invalidateQueries({ queryKey: ['fleet'] });
		},
		onError: (err: Error) => setMessage(err.message),
	});

	return (
		<div className="space-y-5 mt-5">
			{message && (
				<p role="status" className="text-sm text-muted-foreground">
					{message}
				</p>
			)}
			{serverInfo && (
				<Card title={m.fleet_identity_title()}>
					<dl className="grid sm:grid-cols-2 gap-3 text-sm">
						<div>
							<dt className="text-muted-foreground">{m.fleet_transport_mode()}</dt>
							<dd>{serverInfo.transportMode}</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">{m.fleet_crypto_identity()}</dt>
							<dd className="font-mono text-xs">
								{serverInfo.agentIdentity ?? m.common_unavailable()}
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">{m.fleet_protocol_version()}</dt>
							<dd>
								{serverInfo.protocolVersion ?? m.status_unknown()}
								{serverInfo.protocolCompatible === false
									? m.fleet_incompatible_suffix()
									: ''}
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">{m.fleet_connection_state()}</dt>
							<dd>
								<Badge status={serverInfo.connectionState} />
							</dd>
						</div>
					</dl>
				</Card>
			)}

			<Card title={m.fleet_server_labels_title()} description={m.fleet_server_labels_desc()}>
				<textarea
					rows={4}
					aria-label={m.fleet_server_labels_title()}
					className="w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm font-mono mb-3"
					placeholder={'environment=production\nregion=eu-central\nrole=wordpress'}
					value={currentLabelsText}
					onChange={(e) => setLabelsInput(e.target.value)}
				/>
				<Button
					disabled={saveLabelsMutation.isPending}
					onClick={() => saveLabelsMutation.mutate()}
				>
					{m.fleet_save_labels()}
				</Button>
			</Card>

			{groups.length > 0 && (
				<Card title={m.fleet_server_groups_title()}>
					<div className="space-y-2">
						{groups.map((group) => {
							const assigned = group.serverIds.includes(serverId);
							return (
								<div
									key={group.id}
									className="flex items-center justify-between border rounded-md p-2.5 text-sm"
								>
									<span>{group.name}</span>
									<Button
										variant={assigned ? 'outline' : 'default'}
										disabled={toggleGroupMutation.isPending}
										onClick={() =>
											toggleGroupMutation.mutate({
												groupId: group.id,
												assigned,
											})
										}
									>
										{assigned
											? m.fleet_remove_from_group()
											: m.fleet_assign_to_group()}
									</Button>
								</div>
							);
						})}
					</div>
				</Card>
			)}

			{credQuery.data && (
				<Card title={m.fleet_cred_title()} description={m.fleet_cred_desc()}>
					<dl className="grid sm:grid-cols-2 gap-3 text-sm mb-4">
						<div>
							<dt className="text-muted-foreground">{m.fleet_fingerprint()}</dt>
							<dd className="font-mono text-xs">{credQuery.data.tokenFingerprint}</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Status</dt>
							<dd>
								<Badge status={credQuery.data.status} />
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">{m.fleet_col_expires()}</dt>
							<dd>
								{new Date(credQuery.data.expiresAt).toLocaleDateString(getLocale())}{' '}
								{m.fleet_days_remaining({ days: credQuery.data.daysUntilExpiry })}
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">{m.fleet_last_rotated()}</dt>
							<dd>{formatDateTime(credQuery.data.rotatedAt)}</dd>
						</div>
					</dl>
					<div className="flex flex-wrap gap-2">
						<Button
							variant="outline"
							disabled={
								credQuery.data.status === 'revoked' || rotateMutation.isPending
							}
							onClick={() => rotateMutation.mutate()}
						>
							{m.fleet_rotate_credential()}
						</Button>
						<Button
							variant="outline"
							disabled={
								credQuery.data.status === 'revoked' || revokeMutation.isPending
							}
							onClick={() => revokeMutation.mutate()}
						>
							{m.fleet_revoke_credential()}
						</Button>
					</div>
				</Card>
			)}

			<RemoteEnrollmentPanel reEnrollServerId={serverId} />
		</div>
	);
}
