import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Card, DataTable, Metric, NavLink } from '@/components/shared/ui';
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
import { formatBytes } from '@/lib/format';
import { unwrap } from '@/lib/providers';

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
			throw new Error(`Invalid label "${trimmed}". Use key=value format.`);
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
					label="Fleet status"
					value={`${totals.online} online / ${totals.servers} total`}
					detail={`Offline ${totals.offline} · Degraded ${totals.degraded} · Stale ${totals.stale} · Unknown ${totals.unknown}`}
				/>
				<Metric
					label="Fleet CPU capacity"
					value={totals.cpuCores == null ? 'Unavailable' : `${totals.cpuCores} cores`}
					detail={`Measured on ${totals.cpuReportedServers} of ${totals.servers} servers`}
				/>
				<Metric
					label="Fleet memory available"
					value={formatGiB(totals.memoryAvailableBytes)}
					detail={
						totals.memoryTotalBytes == null
							? 'No memory telemetry reported'
							: `of ${formatGiB(totals.memoryTotalBytes)} (${totals.memoryReportedServers}/${totals.servers} servers)`
					}
				/>
				<Metric
					label="Fleet storage available"
					value={formatGiB(totals.diskAvailableBytes)}
					detail={
						totals.diskTotalBytes == null
							? 'No storage telemetry reported'
							: `of ${formatGiB(totals.diskTotalBytes)} (${totals.diskReportedServers}/${totals.servers} servers)`
					}
				/>
				<Metric
					label="Running containers"
					value={
						totals.runningContainers == null ? 'Unavailable' : totals.runningContainers
					}
					detail={`Reported by ${totals.containersReportedServers}/${totals.servers} servers`}
				/>
				<Metric
					label="Hosted workloads"
					value={`${totals.websites} sites · ${totals.databaseInstances} DB instances`}
					detail="Persisted across managed servers"
				/>
				<Metric
					label="Backup health"
					value={`${totals.healthyBackupServers} healthy`}
					detail={
						totals.degradedBackupServers > 0
							? `${totals.degradedBackupServers} servers degraded`
							: 'No degraded backup repositories'
					}
				/>
				<Metric
					label="Security & agent versions"
					value={`${totals.managedSecurityServers} managed CrowdSec`}
					detail={versionSummary || 'No agent versions reported'}
				/>
			</div>
			<p className="text-xs text-muted-foreground">
				Fleet snapshot measured {new Date(measuredAt).toLocaleTimeString()} · Missing
				telemetry is never reported as zero utilization.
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
			setFeedback('Server group created.');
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
			setFeedback('Server group renamed.');
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const deleteGroupMutation = useMutation({
		mutationFn: async (groupId: string) => unwrap(await deleteServerGroup({ data: groupId })),
		onSuccess: async () => {
			setFeedback('Empty server group deleted.');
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
			setFeedback(`Fleet operation ${op.type} finished with status ${op.status}.`);
			await invalidateFleet();
		},
		onError: (err: Error) => setFeedback(err.message),
	});

	const cancelFleetOpMutation = useMutation({
		mutationFn: async (id: string) => unwrap(await cancelFleetOperationAction({ data: id })),
		onSuccess: async () => {
			setFeedback('Fleet operation cancelled.');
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

			<Card
				title="Fleet filter & server groups"
				description="Organize managed servers into groups and filter fleet views by group or label."
			>
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Filter by group</span>
						<NativeSelect
							aria-label="Filter by group"
							value={groupFilter}
							onChange={(e) => setGroupFilter(e.target.value)}
						>
							<option value="">All server groups</option>
							{groups.map((g) => (
								<option key={g.id} value={g.id}>
									{g.name} ({g.serverIds.length})
								</option>
							))}
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Filter by label key</span>
						<Input
							className="w-full"
							aria-label="Filter by label key"
							placeholder="environment"
							value={labelKeyFilter}
							onChange={(e) => setLabelKeyFilter(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Filter by label value</span>
						<Input
							className="w-full"
							aria-label="Filter by label value"
							placeholder="production"
							value={labelValueFilter}
							onChange={(e) => setLabelValueFilter(e.target.value)}
						/>
					</label>
				</div>

				<div className="flex flex-wrap gap-2 items-end border-t pt-4 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">New group name</span>
						<Input
							aria-label="New group name"
							placeholder="eu-production"
							value={newGroupName}
							onChange={(e) => setNewGroupName(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Description</span>
						<Input
							aria-label="New group description"
							placeholder="Primary WordPress fleet"
							value={newGroupDescription}
							onChange={(e) => setNewGroupDescription(e.target.value)}
						/>
					</label>
					<Button
						disabled={!newGroupName.trim() || createGroupMutation.isPending}
						onClick={() => createGroupMutation.mutate()}
					>
						Create group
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
										{group.serverIds.length} server
										{group.serverIds.length === 1 ? '' : 's'}
										{group.description ? ` · ${group.description}` : ''}
									</span>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									{renameTargetId === group.id ? (
										<>
											<Input
												aria-label={`Rename ${group.name}`}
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
												Save
											</Button>
											<Button
												variant="outline"
												onClick={() => setRenameTargetId('')}
											>
												Cancel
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
											Rename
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
										Delete empty
									</Button>
								</div>
							</div>
						))}
					</div>
				)}
			</Card>

			{showInventoryTable && (
				<Card
					title="Fleet inventory & telemetry"
					description="Connection state, transport, labels, capacity, and security/backup health across servers."
				>
					<DataTable
						rows={servers}
						columns={[
							{
								key: 'select',
								label: 'Select',
								value: (row) =>
									activeSelectedServers.includes(row.id) ? 'Selected' : '',
								render: (row) => (
									<input
										type="checkbox"
										aria-label={`Select ${row.name}`}
										checked={activeSelectedServers.includes(row.id)}
										onChange={() => toggleServer(row.id)}
									/>
								),
							},
							{
								key: 'name',
								label: 'Server',
								value: (row) => row.name,
								render: (row) => (
									<NavLink href={`/servers/${row.id}`} className="font-medium">
										{row.name}
									</NavLink>
								),
							},
							{
								key: 'state',
								label: 'Connection',
								value: (row) => row.connectionState,
								render: (row) => <Badge status={row.connectionState} />,
							},
							{
								key: 'transport',
								label: 'Transport',
								value: (row) =>
									`${row.transportMode} · ${row.agentVersion ?? 'unknown'}`,
							},
							{
								key: 'capacity',
								label: 'Capacity',
								value: (row) =>
									row.telemetry.cpuCores == null
										? 'Unavailable'
										: `${row.telemetry.cpuCores} CPU · ${formatGiB(row.telemetry.memoryAvailableBytes)} free`,
							},
							{
								key: 'labels',
								label: 'Labels',
								value: (row) =>
									Object.entries(row.labels)
										.map(([k, v]) => `${k}=${v}`)
										.join(', ') || 'None',
							},
							{
								key: 'health',
								label: 'Backups / Security',
								value: (row) => `${row.backupHealth} / ${row.securityHealth}`,
							},
						]}
					/>
				</Card>
			)}

			<Card
				title="Fleet operations"
				description="Run controlled, audited operations across selected servers with parent/child progress and partial-failure visibility."
			>
				{!showInventoryTable && activeSelectedServers.length === 0 && (
					<p className="mb-3 text-xs text-muted-foreground">
						Select one or more servers from the Servers table above to run a fleet
						operation.
					</p>
				)}
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Operation</span>
						<NativeSelect
							aria-label="Fleet operation type"
							value={fleetOpType}
							onChange={(e) => setFleetOpType(e.target.value as typeof fleetOpType)}
						>
							<option value="reconcile_status">
								Reconcile agent status & operations
							</option>
							<option value="proxy_check">Verify Traefik proxy health</option>
							<option value="security_sync">Verify CrowdSec security health</option>
							<option value="rotate_credentials">
								Rotate remote agent credentials
							</option>
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Rollout strategy</span>
						<NativeSelect
							aria-label="Rollout strategy"
							value={rolloutStrategy}
							onChange={(e) =>
								setRolloutStrategy(e.target.value as typeof rolloutStrategy)
							}
						>
							<option value="staggered">Staggered (one server at a time)</option>
							<option value="canary">Canary (halt on first failure)</option>
							<option value="parallel">Bounded parallel</option>
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Concurrency limit</span>
						<Input
							className="w-full"
							type="number"
							min={1}
							max={10}
							aria-label="Concurrency limit"
							value={concurrencyLimit}
							onChange={(e) => setConcurrencyLimit(Number(e.target.value) || 1)}
						/>
					</label>
				</div>
				<Button
					disabled={activeSelectedServers.length === 0 || runFleetOpMutation.isPending}
					onClick={() => runFleetOpMutation.mutate()}
				>
					Run on {activeSelectedServers.length} selected server
					{activeSelectedServers.length === 1 ? '' : 's'}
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
											{op.rolloutStrategy} · limit {op.concurrencyLimit}
										</span>
									</div>
									{['Pending', 'Running'].includes(op.status) && (
										<Button
											variant="outline"
											onClick={() => cancelFleetOpMutation.mutate(op.id)}
										>
											Cancel remaining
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
											<span>— {target.status}</span>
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

			<Card
				title="Assisted workload placement"
				description="Evaluate eligible servers using live online status, capabilities, labels, and unreserved capacity."
			>
				<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3 *:min-w-0">
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Workload</span>
						<NativeSelect
							aria-label="Placement workload type"
							value={placementWorkload}
							onChange={(e) =>
								setPlacementWorkload(e.target.value as typeof placementWorkload)
							}
						>
							<option value="wordpress">WordPress website</option>
							<option value="database">Managed database</option>
							<option value="container">Docker container</option>
						</NativeSelect>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">CPU cores</span>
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
						<span className="text-muted-foreground block">Memory (MiB)</span>
						<Input
							className="w-full"
							type="number"
							min="64"
							value={placementMem}
							onChange={(e) => setPlacementMem(e.target.value)}
						/>
					</label>
					<label className="text-sm space-y-1">
						<span className="text-muted-foreground block">Storage (MiB)</span>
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
						Label constraints (optional, one key=value per line)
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
					Evaluate placement
				</Button>
				{placementMutation.data && (
					<div className="mt-4 space-y-2 border-t pt-3 text-sm">
						<p className="font-medium">
							{placementMutation.data.recommendedServerId
								? `Recommended server: ${
										placementMutation.data.candidates.find(
											(c) =>
												c.serverId ===
												placementMutation.data?.recommendedServerId,
										)?.serverName
									}`
								: 'No eligible server currently satisfies all requirements.'}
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
											? `Eligible (score ${candidate.score})`
											: 'Ineligible'}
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
			title={reEnrollServerId ? 'Generate re-enrollment token' : 'Enroll remote agent'}
			description="Issue a short-lived, single-use token so a remote Rust agent can initiate an authenticated outbound connection without exposing public management ports."
		>
			<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3 *:min-w-0">
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">Server display name</span>
					<Input
						className="w-full"
						aria-label="Remote server display name"
						placeholder="eu-web-01"
						value={serverName}
						onChange={(e) => setServerName(e.target.value)}
					/>
				</label>
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">
						Expected hostname (optional)
					</span>
					<Input
						className="w-full"
						aria-label="Expected hostname"
						placeholder="eu-web-01.internal"
						value={expectedHostname}
						onChange={(e) => setExpectedHostname(e.target.value)}
					/>
				</label>
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">Assign to group (optional)</span>
					<NativeSelect
						aria-label="Enrollment server group"
						value={groupId}
						onChange={(e) => setGroupId(e.target.value)}
					>
						<option value="">No group</option>
						{(fleetQuery.data?.groups ?? []).map((g) => (
							<option key={g.id} value={g.id}>
								{g.name}
							</option>
						))}
					</NativeSelect>
				</label>
				<label className="text-sm space-y-1">
					<span className="text-muted-foreground block">Token lifetime (minutes)</span>
					<Input
						className="w-full"
						type="number"
						min={5}
						max={60}
						aria-label="Token lifetime minutes"
						value={expiresMinutes}
						onChange={(e) => setExpiresMinutes(e.target.value)}
					/>
				</label>
			</div>
			<label className="text-sm space-y-1 block mb-3">
				<span className="text-muted-foreground block">
					Initial labels (optional, one key=value per line)
				</span>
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
				Generate enrollment token
			</Button>

			{issued && (
				<div className="mt-4 border rounded-md p-3 space-y-2">
					<p className="text-sm font-medium">
						Single-use token generated for {issued.serverName} (expires{' '}
						{new Date(issued.expiresAt).toLocaleString()}). Copy it now — plaintext
						tokens are not stored.
					</p>
					<pre className="text-xs font-mono overflow-x-auto p-2 rounded bg-muted">
						{`SYSCRAFT_CONTROL_PLANE_URL="${origin}" \\\nSYSCRAFT_ENROLLMENT_TOKEN="${issued.token}" \\\n${reEnrollServerId ? 'SYSCRAFT_REENROLL=1 \\\n' : ''}syscraft-agent`}
					</pre>
				</div>
			)}

			{!reEnrollServerId && (tokensQuery.data ?? []).length > 0 && (
				<div className="mt-5 border-t pt-4">
					<h3 className="text-sm font-medium mb-2">Recent enrollment tokens</h3>
					<DataTable
						rows={tokensQuery.data ?? []}
						columns={[
							{ key: 'name', label: 'Server', value: (r) => r.serverName },
							{
								key: 'status',
								label: 'Status',
								value: (r) => r.status,
								render: (r) => <Badge status={r.status} />,
							},
							{
								key: 'expires',
								label: 'Expires',
								value: (r) => new Date(r.expiresAt).toLocaleString(),
							},
						]}
						actions={(row) =>
							row.status === 'active'
								? [
										{
											label: 'Revoke',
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
			setMessage('Server labels saved.');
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
			setMessage('Server group membership updated.');
			await client.invalidateQueries({ queryKey: ['fleet'] });
		},
		onError: (err: Error) => setMessage(err.message),
	});

	const rotateMutation = useMutation({
		mutationFn: async () => unwrap(await rotateServerCredential({ data: serverId })),
		onSuccess: async (res) => {
			setMessage(`Credential rotation queued (fingerprint ${res.tokenFingerprint}).`);
			await client.invalidateQueries({ queryKey: ['fleet'] });
		},
		onError: (err: Error) => setMessage(err.message),
	});

	const revokeMutation = useMutation({
		mutationFn: async () => unwrap(await revokeServerCredential({ data: serverId })),
		onSuccess: async () => {
			setMessage('Agent credential revoked and active session disconnected.');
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
				<Card title="Agent identity & capabilities">
					<dl className="grid sm:grid-cols-2 gap-3 text-sm">
						<div>
							<dt className="text-muted-foreground">Transport mode</dt>
							<dd>{serverInfo.transportMode}</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Cryptographic agent identity</dt>
							<dd className="font-mono text-xs">
								{serverInfo.agentIdentity ?? 'Unavailable'}
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Protocol version</dt>
							<dd>
								{serverInfo.protocolVersion ?? 'Unknown'}
								{serverInfo.protocolCompatible === false ? ' (Incompatible)' : ''}
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Connection state</dt>
							<dd>
								<Badge status={serverInfo.connectionState} />
							</dd>
						</div>
					</dl>
				</Card>
			)}

			<Card
				title="Server labels"
				description="Labels are used for filtering and workload placement constraints, never for authorization."
			>
				<textarea
					rows={4}
					aria-label="Server labels"
					className="w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm font-mono mb-3"
					placeholder={'environment=production\nregion=eu-central\nrole=wordpress'}
					value={currentLabelsText}
					onChange={(e) => setLabelsInput(e.target.value)}
				/>
				<Button
					disabled={saveLabelsMutation.isPending}
					onClick={() => saveLabelsMutation.mutate()}
				>
					Save labels
				</Button>
			</Card>

			{groups.length > 0 && (
				<Card title="Server groups">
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
										{assigned ? 'Remove from group' : 'Assign to group'}
									</Button>
								</div>
							);
						})}
					</div>
				</Card>
			)}

			{credQuery.data && (
				<Card
					title="Agent credential lifecycle"
					description="Rotate, revoke, or replace enrolled remote agent credentials."
				>
					<dl className="grid sm:grid-cols-2 gap-3 text-sm mb-4">
						<div>
							<dt className="text-muted-foreground">Fingerprint</dt>
							<dd className="font-mono text-xs">{credQuery.data.tokenFingerprint}</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Status</dt>
							<dd>
								<Badge status={credQuery.data.status} />
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Expires</dt>
							<dd>
								{new Date(credQuery.data.expiresAt).toLocaleDateString()} (
								{credQuery.data.daysUntilExpiry} days remaining)
							</dd>
						</div>
						<div>
							<dt className="text-muted-foreground">Last rotated</dt>
							<dd>
								{credQuery.data.rotatedAt
									? new Date(credQuery.data.rotatedAt).toLocaleString()
									: 'Never'}
							</dd>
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
							Rotate credential
						</Button>
						<Button
							variant="outline"
							disabled={
								credQuery.data.status === 'revoked' || revokeMutation.isPending
							}
							onClick={() => revokeMutation.mutate()}
						>
							Revoke credential
						</Button>
					</div>
				</Card>
			)}

			<RemoteEnrollmentPanel reEnrollServerId={serverId} />
		</div>
	);
}
