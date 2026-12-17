import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Card, DataTable, FieldsForm, NavLink, PageHeader, Tabs } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import {
	addBackupRepository,
	createBackup,
	createBackupRestore,
	exportBackupRecovery,
	getBackupSources,
	getBackups,
	mutateBackupRepository,
	saveBackupSchedule,
} from '@/lib/backups.functions';
import { formatBytes } from '@/lib/format';
import { getInfrastructure } from '@/lib/infrastructure.functions';
import { keys, unwrap } from '@/lib/providers';
import { OperationPanel } from './docker-management';

const key = keys.backups;
const verificationNames: Record<string, string> = {
	not_verified: 'Not verified',
	metadata_verified: 'Snapshot metadata verified',
	repository_checked: 'Repository checked',
	restore_tested: 'Restore tested',
	verification_failed: 'Verification failed',
};
export function BackupHosting({
	resourceId,
	section,
	backupId,
}: {
	resourceId?: string;
	section?: string;
	backupId?: string;
}) {
	const client = useQueryClient(),
		query = useQuery({
			queryKey: key,
			queryFn: async () => unwrap(await getBackups()),
			refetchInterval: 5000,
		});
	const sources = useQuery({
		queryKey: ['backup-sources'],
		queryFn: async () => unwrap(await getBackupSources()),
	});
	const infrastructure = useQuery({
		queryKey: ['backup-servers'],
		queryFn: async () => unwrap(await getInfrastructure()),
	});
	const [ready, setReady] = useState(false),
		[error, setError] = useState(''),
		[confirm, setConfirm] = useState<{
			kind: 'run' | 'recovery';
			id: string;
			name: string;
		} | null>(null),
		[repositoryId, setRepositoryId] = useState('');
	useEffect(() => setReady(true), []);
	const refresh = useCallback(async () => {
		await Promise.all([
			client.invalidateQueries({ queryKey: key }),
			client.invalidateQueries({ queryKey: keys.backupSources }),
			client.invalidateQueries({ queryKey: keys.databaseInstances }),
			client.invalidateQueries({ queryKey: keys.fleet }),
		]);
	}, [client]);
	const data = query.data,
		repositories = data?.repositories ?? [],
		selected = repositories.find((r) => r.id === repositoryId) ?? repositories[0];
	const policies = (data?.policies ?? []).filter(
			(p) => !resourceId || p.resourceId === resourceId,
		),
		snapshots = (data?.snapshots ?? []).filter(
			(s) => !resourceId || s.resourceId === resourceId,
		),
		runs = (data?.runs ?? []).filter((r) => !resourceId || r.resourceId === resourceId);
	const detailed = snapshots.find((s) => s.id === backupId);
	const detailedRepository = repositories.find((repo) => repo.id === detailed?.repositoryId);
	const restoreTargets = (data?.databaseRestoreTargets ?? []).filter(
		(target) =>
			target.serverId === detailedRepository?.serverId && target.engine === detailed?.engine,
	);
	async function action(work: () => Promise<unknown>) {
		setError('');
		try {
			await work();
			await refresh();
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : 'Backup operation unavailable');
		}
	}
	function resourceName(id: string) {
		return sources.data?.find((s) => s.id === id)?.name ?? id;
	}
	return (
		<>
			<PageHeader
				title={resourceId ? 'Resource backups' : 'Backups and recovery'}
				description="Encrypted repositories, persistent backup jobs and explicit verification levels."
			/>
			<Tabs
				label="Backup sections"
				active={
					section === 'storage'
						? '/backups/storage'
						: section === 'schedules'
							? '/backups/schedules'
							: '/backups'
				}
				items={[
					{ label: 'Overview', href: '/backups' },
					{ label: 'Repositories', href: '/backups/storage' },
					{ label: 'Schedules', href: '/backups/schedules' },
				]}
			/>
			{(error || query.error) && <p role="alert">{error || query.error?.message}</p>}
			{query.isPending && <p role="status">Loading backup records…</p>}
			{data && (
				<Card title="Recovery health">
					<p>
						{snapshots.length} recorded snapshots ·{' '}
						{
							new Set(
								snapshots
									.filter((s) => s.verification === 'restore_tested')
									.map((s) => s.resourceId),
							).size
						}{' '}
						resources with a tested restore ·{' '}
						{runs.filter((r) => ['Failed', 'Interrupted'].includes(r.status)).length}{' '}
						failed or interrupted runs
					</p>
					<p className="text-sm mt-2">
						A schedule does not prove recoverability. Repository checks and application
						restore tests are separate verification levels. Local repositories do not
						protect against loss of the server.
					</p>
				</Card>
			)}
			{section !== 'schedules' && (
				<Card title="Repositories">
					<DataTable
						rows={repositories}
						columns={[
							{ key: 'name', label: 'Repository', value: (r) => r.name },
							{ key: 'server', label: 'Server', value: (r) => r.serverName },
							{
								key: 'storage',
								label: 'Storage',
								value: (r) =>
									r.destination.type === 'local'
										? 'Local filesystem'
										: 'HTTPS S3 compatible',
							},
							{ key: 'health', label: 'Health', value: (r) => r.health },
							{
								key: 'check',
								label: 'Last repository check',
								value: (r) =>
									r.lastCheckedAt
										? new Date(r.lastCheckedAt).toLocaleString()
										: 'Never',
							},
						]}
					/>
					<div className="flex flex-wrap gap-2 mt-4">
						{repositories.map((r) => (
							<Button
								key={r.id}
								variant={selected?.id === r.id ? 'default' : 'outline'}
								onClick={() => setRepositoryId(r.id)}
							>
								{r.name}
							</Button>
						))}
					</div>
					{selected && (
						<div className="flex flex-wrap gap-2 mt-4">
							{(['inspect', 'check', 'check_data', 'stats'] as const).map(
								(command) => (
									<Button
										key={command}
										variant="outline"
										onClick={() =>
											void action(async () =>
												unwrap(
													await mutateBackupRepository({
														data: {
															idempotencyKey: crypto.randomUUID(),
															repositoryId: selected.id,
															command,
														},
													}),
												),
											)
										}
									>
										{
											{
												inspect: 'Inspect',
												check: 'Check repository',
												check_data: 'Check all data',
												stats: 'Refresh storage usage',
											}[command]
										}
									</Button>
								),
							)}
							<Button
								variant="outline"
								onClick={() =>
									setConfirm({
										kind: 'recovery',
										id: selected.id,
										name: selected.name,
									})
								}
							>
								Export sensitive recovery material
							</Button>
						</div>
					)}
					{selected && (
						<OperationPanel
							serverId={selected.serverId}
							resourceId={selected.id}
							onSettled={refresh}
						/>
					)}
				</Card>
			)}
			{section === 'storage' && selected && (
				<Card title="Repository maintenance">
					<FieldsForm
						key={selected.id}
						fields={[
							{
								name: 'policy',
								label: 'Retention policy',
								required: true,
								options: policies
									.filter((policy) => policy.repositoryId === selected.id)
									.map((policy) => ({ value: policy.id, label: policy.name })),
							},
						]}
						initial={{ policy: '' }}
						submit="Preview retention"
						successMessage="Retention preview queued."
						onSave={async ({ policy }) => {
							unwrap(
								await mutateBackupRepository({
									data: {
										idempotencyKey: crypto.randomUUID(),
										repositoryId: selected.id,
										command: 'retention_preview',
										policyId: policy,
									},
								}),
							);
							refresh();
						}}
					/>
					{(data?.reviews ?? [])
						.filter((review) => review.repositoryId === selected.id)
						.map((review) => (
							<div key={review.id} className="my-3 border-t pt-3">
								<p>
									{policies.find((policy) => policy.id === review.policyId)?.name}{' '}
									· {review.snapshotIds.length} snapshots eligible
								</p>
								{review.appliedAt ? (
									<p>Applied</p>
								) : new Date(review.expiresAt).getTime() <= Date.now() ? (
									<p>Preview expired</p>
								) : (
									review.snapshotIds.length > 0 && (
										<FieldsForm
											fields={[
												{
													name: 'confirmName',
													label: `Type ${selected.name} to confirm`,
													required: true,
												},
											]}
											initial={{ confirmName: '' }}
											submit="Forget reviewed snapshots"
											successMessage="Retention application queued."
											onSave={async ({ confirmName }) => {
												unwrap(
													await mutateBackupRepository({
														data: {
															idempotencyKey: crypto.randomUUID(),
															repositoryId: selected.id,
															command: 'retention_apply',
															policyId: review.policyId,
															previewId: review.id,
															confirmName,
														},
													}),
												);
												refresh();
											}}
										>
											<details>
												<summary>Review snapshot IDs</summary>
												<ul>
													{review.snapshotIds.map((id) => (
														<li
															className="break-all font-mono"
															key={id}
														>
															{id}
														</li>
													))}
												</ul>
											</details>
										</FieldsForm>
									)
								)}
							</div>
						))}
					<FieldsForm
						key={`prune-${selected.id}`}
						fields={[
							{
								name: 'confirmName',
								label: `Type ${selected.name} to approve pruning`,
								required: true,
							},
						]}
						initial={{ confirmName: '' }}
						submit="Prune repository"
						successMessage="Pruning queued."
						onSave={async ({ confirmName }) => {
							unwrap(
								await mutateBackupRepository({
									data: {
										idempotencyKey: crypto.randomUUID(),
										repositoryId: selected.id,
										command: 'prune',
										confirmName,
									},
								}),
							);
							refresh();
						}}
					>
						<p>Pruning reclaims data blocks that no retained snapshot references.</p>
					</FieldsForm>
				</Card>
			)}
			{ready && section === 'storage' && (
				<Card title="Add encrypted repository">
					<FieldsForm
						fields={(v) => [
							{ name: 'name', label: 'Repository name', required: true },
							{
								name: 'serverId',
								label: 'Server',
								required: true,
								options: [
									{ value: '', label: 'Choose a server' },
									...(infrastructure.data?.servers ?? []).map((r) => ({
										value: r.server.id,
										label: r.server.name,
									})),
								],
							},
							{
								name: 'type',
								label: 'Storage type',
								options: [
									{ value: 'local', label: 'Local filesystem' },
									{ value: 's3', label: 'S3 compatible (HTTPS)' },
								],
							},
							...(v.type === 's3'
								? [
										{
											name: 'endpoint',
											label: 'HTTPS endpoint',
											required: true,
											placeholder: 'https://s3.example.com',
										},
										{ name: 'bucket', label: 'Bucket', required: true },
										{ name: 'region', label: 'Region', required: true },
										{
											name: 'accessKey',
											label: 'Storage access key',
											type: 'password',
											required: true,
										},
										{
											name: 'secretKey',
											label: 'Storage secret key',
											type: 'password',
											required: true,
										},
									]
								: []),
						]}
						initial={{
							name: '',
							serverId: '',
							type: 'local',
							endpoint: '',
							bucket: '',
							region: 'us-east-1',
							accessKey: '',
							secretKey: '',
						}}
						submit="Initialize encrypted repository"
						successMessage="Repository initialization queued."
						onSave={async (v) => {
							unwrap(
								await addBackupRepository({
									data: {
										idempotencyKey: crypto.randomUUID(),
										serverId: v.serverId!,
										name: v.name!,
										destination:
											v.type === 's3'
												? {
														type: 's3',
														endpoint: v.endpoint!,
														bucket: v.bucket!,
														region: v.region!,
													}
												: { type: 'local' },
										...(v.type === 's3'
											? { accessKey: v.accessKey!, secretKey: v.secretKey! }
											: {}),
									},
								}),
							);
							await refresh();
						}}
					/>
					<p className="text-sm mt-3">
						Local paths are managed by the agent. Repository passwords are generated
						automatically. Export recovery material and keep it separately from
						SysCraft.
					</p>
				</Card>
			)}
			<Card title="Backup policies">
				<DataTable
					rows={policies}
					columns={[
						{ key: 'name', label: 'Policy', value: (p) => p.name },
						{
							key: 'resource',
							label: 'Resource',
							value: (p) => resourceName(p.resourceId),
						},
						{
							key: 'schedule',
							label: 'Schedule',
							value: (p) => `${p.cron} · ${p.timezone}`,
						},
						{
							key: 'state',
							label: 'Automatic backups',
							value: (p) => (p.enabled ? 'Enabled' : 'Disabled'),
						},
						{
							key: 'next',
							label: 'Next run',
							value: (p) =>
								p.enabled ? new Date(p.nextRunAt).toLocaleString() : 'Manual only',
						},
					]}
					actions={(p) => [
						{
							label: 'Back up now',
							onClick: () => setConfirm({ kind: 'run', id: p.id, name: p.name }),
						},
					]}
				/>
			</Card>
			{ready && (section === 'schedules' || resourceId) && (
				<Card title="Configure backup policy">
					<FieldsForm
						fields={(v) => [
							{ name: 'name', label: 'Policy name', required: true },
							{
								name: 'repositoryId',
								label: 'Repository',
								required: true,
								options: [
									{ value: '', label: 'Choose a repository' },
									...repositories.map((r) => ({
										value: r.id,
										label: `${r.name} · ${r.serverName}`,
									})),
								],
							},
							{
								name: 'resource',
								label: 'Source resource',
								required: true,
								options: [
									{ value: '', label: 'Choose a managed resource' },
									...(sources.data ?? [])
										.filter(
											(s) =>
												(!resourceId || s.id === resourceId) &&
												s.serverId ===
													repositories.find(
														(r) => r.id === v.repositoryId,
													)?.serverId,
										)
										.map((s) => ({
											value: `${s.type}:${s.id}`,
											label: `${s.name} · ${s.type}`,
										})),
								],
							},
							{ name: 'cron', label: 'Schedule (five-field cron)', required: true },
							{ name: 'timezone', label: 'Schedule timezone', required: true },
							{
								name: 'consistency',
								label: 'Consistency',
								options: [
									{
										value: 'offline',
										label: 'Maintenance: stop known writers during capture',
									},
									{
										value: 'best_effort',
										label: 'Best effort online: files and database may differ',
									},
								],
							},
							{
								name: 'enabled',
								label: 'Automatic execution',
								options: [
									{ value: 'false', label: 'Disabled (manual backups only)' },
									{ value: 'true', label: 'Enabled' },
								],
							},
							{
								name: 'temporaryMiB',
								label: 'Temporary storage limit (MiB)',
								type: 'number',
								min: 1,
								required: true,
							},
							{
								name: 'timeout',
								label: 'Execution timeout (seconds)',
								type: 'number',
								min: 60,
								max: 480,
								required: true,
							},
							{
								name: 'uploadKiB',
								label: 'Upload limit (KiB/s; 0 is unlimited)',
								type: 'number',
								min: 0,
								required: true,
							},
							...['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'].map(
								(name) => ({
									name,
									label: `Keep ${name}`,
									type: 'number',
									min: 0,
									max: 10000,
									required: true,
								}),
							),
						]}
						normalizeValues={(v, field) =>
							field === 'repositoryId' ? { ...v, resource: '' } : v
						}
						initial={{
							name: '',
							repositoryId: selected?.id ?? '',
							resource: '',
							cron: '0 2 * * *',
							timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
							consistency: 'offline',
							enabled: 'false',
							temporaryMiB: '10240',
							timeout: '480',
							uploadKiB: '0',
							last: '7',
							hourly: '0',
							daily: '7',
							weekly: '4',
							monthly: '12',
							yearly: '1',
						}}
						submit="Save backup policy"
						successMessage="Backup policy saved."
						onSave={async (v) => {
							const [type, id] = v.resource!.split(':');
							unwrap(
								await saveBackupSchedule({
									data: {
										name: v.name!,
										repositoryId: v.repositoryId!,
										source: {
											resourceType: type as
												| 'website'
												| 'database'
												| 'volume'
												| 'configuration',
											resourceId: id!,
										},
										cron: v.cron!,
										timezone: v.timezone!,
										consistency: v.consistency as 'offline' | 'best_effort',
										enabled: v.enabled === 'true',
										limits: {
											timeout_seconds: Number(v.timeout),
											temporary_bytes: Number(v.temporaryMiB) * 1048576,
											upload_kib: Number(v.uploadKiB),
											download_kib: 0,
										},
										retention: {
											last: Number(v.last),
											hourly: Number(v.hourly),
											daily: Number(v.daily),
											weekly: Number(v.weekly),
											monthly: Number(v.monthly),
											yearly: Number(v.yearly),
										},
									},
								}),
							);
							await refresh();
						}}
					/>
					<p className="text-sm mt-3">
						Enabling maintenance schedules permits downtime during capture. Missed
						windows produce at most one catch-up run. During daylight-saving changes,
						missing local times are skipped and repeated local times have two separate
						UTC windows. Retention is saved for review; saving a policy does not delete
						snapshots.
					</p>
				</Card>
			)}
			<Card title="Backup history">
				<DataTable
					rows={runs}
					columns={[
						{
							key: 'resource',
							label: 'Resource',
							value: (r) => resourceName(r.resourceId),
						},
						{
							key: 'window',
							label: 'Window',
							value: (r) => new Date(r.window).toLocaleString(),
						},
						{ key: 'status', label: 'Status', value: (r) => r.status },
						{
							key: 'size',
							label: 'Captured data',
							value: (r) => formatBytes(r.bytes, { unit: 'MiB' }),
						},
						{ key: 'error', label: 'Failure', value: (r) => r.errorCode ?? '—' },
					]}
				/>
			</Card>
			<Card title="Snapshots">
				<DataTable
					rows={snapshots}
					columns={[
						{
							key: 'resource',
							label: 'Resource',
							value: (s) => resourceName(s.resourceId),
						},
						{
							key: 'created',
							label: 'Created',
							value: (s) => new Date(s.createdAt).toLocaleString(),
						},
						{
							key: 'verification',
							label: 'Verification level',
							value: (s) => verificationNames[s.verification] ?? s.verification,
						},
						{
							key: 'snapshot',
							label: 'Restic snapshot',
							value: (s) => s.resticId.slice(0, 12),
							render: (s) => (
								<NavLink href={`/backups/${s.id}`}>
									{s.resticId.slice(0, 12)}
								</NavLink>
							),
						},
					]}
				/>
			</Card>
			{detailed && (
				<Card title="Snapshot details">
					<dl className="grid grid-cols-2 gap-4.5 md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
						<div>
							<dt>Snapshot</dt>
							<dd className="break-all">{detailed.resticId}</dd>
						</div>
						<div>
							<dt>Source</dt>
							<dd>{resourceName(detailed.resourceId)}</dd>
						</div>
						<div>
							<dt>Backup format</dt>
							<dd>SysCraft {detailed.format}</dd>
						</div>
						<div>
							<dt>Verification</dt>
							<dd>{verificationNames[detailed.verification]}</dd>
						</div>
					</dl>
					<FieldsForm
						fields={[]}
						initial={{}}
						submit="Verify snapshot files"
						successMessage="Snapshot verification queued."
						onSave={async () => {
							unwrap(
								await createBackupRestore({
									data: {
										idempotencyKey: crypto.randomUUID(),
										snapshotId: detailed.id,
										mode: 'files',
										targetName: 'Snapshot file verification',
										acknowledgeDataLoss: false,
										acknowledgeDowntime: false,
									},
								}),
							);
							refresh();
						}}
					/>
					<p className="my-2 text-sm">
						Restores the snapshot into temporary agent storage and checks its files
						against the backup manifest.
					</p>
					{detailed.websiteRestoreAvailable && (
						<FieldsForm
							title="Restore as a new WordPress site"
							description="Creates a separate site on this server with a development hostname and new database credentials."
							fields={[{ name: 'name', label: 'New website name', required: true }]}
							initial={{ name: '' }}
							submit="Queue WordPress restore"
							successMessage="WordPress restore queued."
							onSave={async ({ name }) => {
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'new',
											targetName: name ?? '',
											acknowledgeDataLoss: false,
											acknowledgeDowntime: false,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					{detailed.websiteRestoreAvailable && (
						<FieldsForm
							key={`overwrite-${detailed.id}`}
							title="Overwrite an existing WordPress site"
							description="SysCraft verifies a staged restore before switching the live hostname. The original site and its data are retained."
							fields={[
								{ name: 'target', label: 'Live primary hostname', required: true },
								{
									name: 'confirmation',
									label: 'Retype the live primary hostname',
									required: true,
								},
								{
									name: 'acknowledge',
									label: 'Overwrite and service downtime',
									options: [
										{
											value: 'confirmed',
											label: 'I accept that the staged site will replace the live site and service may be interrupted',
										},
									],
									required: true,
								},
							]}
							initial={{ target: '', confirmation: '', acknowledge: '' }}
							submit="Queue WordPress overwrite"
							successMessage="WordPress overwrite queued."
							onSave={async ({ target, confirmation, acknowledge }) => {
								if (
									!target ||
									confirmation !== target ||
									acknowledge !== 'confirmed'
								) {
									throw new Error(
										'Retype the live hostname and acknowledge overwrite and downtime.',
									);
								}
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'overwrite',
											targetName: target,
											confirmName: confirmation,
											acknowledgeDataLoss: true,
											acknowledgeDowntime: true,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					{detailed.resourceType === 'volume' && (
						<FieldsForm
							title="Test volume restore"
							description="Verifies file contents, ownership, and permissions in an isolated container that is removed after the test."
							fields={[]}
							initial={{}}
							submit="Queue volume restore test"
							successMessage="Volume restore test queued."
							onSave={async () => {
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'test',
											targetName: 'Volume restore test',
											acknowledgeDataLoss: false,
											acknowledgeDowntime: false,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					{detailed.resourceType === 'volume' && (
						<FieldsForm
							title="Restore as a new volume"
							fields={[{ name: 'name', label: 'New volume name', required: true }]}
							initial={{ name: '' }}
							submit="Queue volume restore"
							successMessage="Volume restore queued."
							onSave={async ({ name }) => {
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'new',
											targetName: name ?? '',
											acknowledgeDataLoss: false,
											acknowledgeDowntime: false,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					{detailed.resourceType === 'volume' && (
						<FieldsForm
							key={detailed.id}
							title="Overwrite an existing volume"
							description="Detach the managed volume from all containers before restoring. SysCraft keeps its previous contents in a separate rollback volume."
							fields={[
								{ name: 'target', label: 'Existing volume name', required: true },
								{
									name: 'confirmation',
									label: 'Retype the existing volume name',
									required: true,
								},
								{
									name: 'acknowledge',
									label: 'Overwrite and service downtime',
									options: [
										{
											value: 'confirmed',
											label: 'I accept that the target contents will be replaced and the volume must remain detached during restoration',
										},
									],
									required: true,
								},
							]}
							initial={{ target: '', confirmation: '', acknowledge: '' }}
							submit="Queue volume overwrite"
							successMessage="Volume overwrite queued."
							onSave={async ({ target, confirmation, acknowledge }) => {
								if (
									!target ||
									confirmation !== target ||
									acknowledge !== 'confirmed'
								) {
									throw new Error(
										'Retype the target name and acknowledge overwrite and downtime.',
									);
								}
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'overwrite',
											targetName: target,
											confirmName: confirmation,
											acknowledgeDataLoss: true,
											acknowledgeDowntime: true,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					{detailed.resourceType === 'database' && restoreTargets.length > 0 && (
						<FieldsForm
							key={detailed.id}
							title="Restore as a new database"
							description="Creates a separate database and credentials on a managed instance of the same engine."
							fields={[
								{
									name: 'instance',
									label: 'Target database instance',
									options: restoreTargets.map((target) => ({
										value: target.id,
										label: target.name,
									})),
									required: true,
								},
								{ name: 'name', label: 'New database name', required: true },
							]}
							initial={{ instance: '', name: '' }}
							submit="Queue database restore"
							successMessage="Database restore queued."
							onSave={async (values) => {
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'new',
											targetName: values.name ?? '',
											targetInstanceId: values.instance,
											acknowledgeDataLoss: false,
											acknowledgeDowntime: false,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					{detailed.databaseOverwriteAvailable && restoreTargets.length > 0 && (
						<FieldsForm
							key={`overwrite-${detailed.id}`}
							title={`Overwrite an existing ${detailed.engine === 'mariadb' ? 'MariaDB' : 'PostgreSQL'} database`}
							description={
								detailed.engine === 'mariadb'
									? 'Disconnect applications before restoring. Both databases must contain only InnoDB tables, with foreign keys confined to their own schema. SysCraft keeps the previous tables in a rollback schema.'
									: 'Disconnect applications from the target before restoring. SysCraft keeps the previous database under a separate rollback name.'
							}
							fields={[
								{
									name: 'instance',
									label: 'Target database instance',
									options: restoreTargets.map((target) => ({
										value: target.id,
										label: target.name,
									})),
									required: true,
								},
								{
									name: 'target',
									label: 'Existing database name',
									required: true,
								},
								{
									name: 'confirmation',
									label: 'Retype the existing database name',
									required: true,
								},
								{
									name: 'acknowledge',
									label: 'Overwrite and service downtime',
									options: [
										{
											value: 'confirmed',
											label: 'I accept that the target data will be replaced and applications must disconnect during the restore',
										},
									],
									required: true,
								},
							]}
							initial={{
								instance: '',
								target: '',
								confirmation: '',
								acknowledge: '',
							}}
							submit="Queue database overwrite"
							successMessage="Database overwrite queued."
							onSave={async ({ instance, target, confirmation, acknowledge }) => {
								if (
									!instance ||
									!target ||
									confirmation !== target ||
									acknowledge !== 'confirmed'
								) {
									throw new Error(
										'Retype the target name and acknowledge overwrite and downtime.',
									);
								}
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'overwrite',
											targetName: target,
											targetInstanceId: instance,
											confirmName: confirmation,
											acknowledgeDataLoss: true,
											acknowledgeDowntime: true,
										},
									}),
								);
								refresh();
							}}
						/>
					)}
					<DataTable
						rows={(data?.restores ?? []).filter(
							(restore) => restore.snapshotId === detailed.id,
						)}
						columns={[
							{ key: 'status', label: 'Status', value: (restore) => restore.status },
							{
								key: 'result',
								label: 'Verification',
								value: (restore) =>
									restore.resourceVerified
										? 'Resource restored and verified'
										: restore.filesVerified
											? 'Files restored and verified'
											: '—',
							},
							...(detailed.resourceType === 'volume' ||
							detailed.resourceType === 'database'
								? [
										{
											key: 'rollback',
											label:
												detailed.resourceType === 'volume'
													? 'Rollback volume'
													: 'Rollback database',
											value: (
												restore: NonNullable<
													typeof data
												>['restores'][number],
											) =>
												restore.rollbackVolume ??
												restore.rollbackDatabase ??
												'—',
											render: (
												restore: NonNullable<
													typeof data
												>['restores'][number],
											) => (
												<span className="break-all">
													{restore.rollbackVolume ??
														restore.rollbackDatabase ??
														'—'}
												</span>
											),
										},
									]
								: []),
						]}
					/>
					{detailedRepository && (
						<OperationPanel
							serverId={detailedRepository.serverId}
							resourceId={detailed.repositoryId}
						/>
					)}
				</Card>
			)}
			{confirm && (
				<Card
					title={
						confirm.kind === 'run'
							? 'Confirm manual backup'
							: 'Export sensitive recovery material'
					}
				>
					<p className="mb-4">
						{confirm.kind === 'run'
							? 'Maintenance policies stop known writers during capture. Review expected downtime before starting.'
							: 'This export contains repository passwords and storage access keys. Store it offline, separately from SysCraft. Anyone holding it may access backup contents.'}
					</p>
					<FieldsForm
						key={`${confirm.kind}:${confirm.id}`}
						fields={[
							{
								name: 'name',
								label: `Type ${confirm.name} to confirm`,
								required: true,
							},
						]}
						initial={{ name: '' }}
						submit={
							confirm.kind === 'run' ? 'Start backup' : 'Download recovery material'
						}
						successMessage="Request completed."
						onSave={async (v) => {
							if (v.name !== confirm.name) throw Error('Name does not match');
							if (confirm.kind === 'run')
								unwrap(
									await createBackup({
										data: {
											idempotencyKey: crypto.randomUUID(),
											policyId: confirm.id,
											acknowledgeDowntime: true,
										},
									}),
								);
							else {
								const recovery = unwrap(
									await exportBackupRecovery({
										data: { repositoryId: confirm.id, confirmName: v.name },
									}),
								);
								const url = URL.createObjectURL(
									new Blob([JSON.stringify(recovery, null, 2)], {
										type: 'application/json',
									}),
								);
								const link = document.createElement('a');
								link.href = url;
								link.download = `syscraft-recovery-${confirm.id}.json`;
								link.click();
								URL.revokeObjectURL(url);
							}
							setConfirm(null);
							await refresh();
						}}
					/>
					<Button className="mt-3" variant="outline" onClick={() => setConfirm(null)}>
						Cancel
					</Button>
				</Card>
			)}
		</>
	);
}
