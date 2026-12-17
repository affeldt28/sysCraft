import { Card, DataTable, FieldsForm, NavLink } from '@/components/shared/ui';
import { createBackupRestore } from '@/lib/backups.functions';
import { formatBytes } from '@/lib/format';
import { unwrap } from '@/lib/providers';
import { OperationPanel } from '../docker-management';
import { type BackupsData, verificationNames } from './shared';

export function BackupHistoryAndRestoreSection({
	data,
	runs,
	snapshots,
	detailed,
	detailedRepository,
	restoreTargets,
	resourceName,
	onRefresh,
}: {
	data: BackupsData | undefined;
	runs: BackupsData['runs'];
	snapshots: BackupsData['snapshots'];
	detailed: BackupsData['snapshots'][number] | undefined;
	detailedRepository: BackupsData['repositories'][number] | undefined;
	restoreTargets: BackupsData['databaseRestoreTargets'];
	resourceName: (id: string) => string;
	onRefresh: () => Promise<void>;
}) {
	return (
		<>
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
							await onRefresh();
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
								await onRefresh();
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
								await onRefresh();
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
								await onRefresh();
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
								await onRefresh();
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
								await onRefresh();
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
								await onRefresh();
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
								await onRefresh();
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
		</>
	);
}
