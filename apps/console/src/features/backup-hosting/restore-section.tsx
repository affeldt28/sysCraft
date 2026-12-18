import { Card, DataTable, FieldsForm, NavLink, translateStatus } from '@/components/shared/ui';
import { createBackupRestore } from '@/lib/backups.functions';
import { formatBytes, formatDateTime } from '@/lib/format';
import { unwrap } from '@/lib/providers';
import * as m from '@/paraglide/messages';
import { OperationPanel } from '../docker-management';
import { type BackupsData, verificationLabel } from './shared';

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
			<Card title={m.backup_history_title()}>
				<DataTable
					rows={runs}
					columns={[
						{
							key: 'resource',
							label: m.backup_col_resource(),
							value: (r) => resourceName(r.resourceId),
						},
						{
							key: 'window',
							label: m.backup_col_window(),
							value: (r) => formatDateTime(r.window),
						},
						{
							key: 'status',
							label: m.backup_col_status(),
							value: (r) => translateStatus(r.status),
						},
						{
							key: 'size',
							label: m.backup_col_captured(),
							value: (r) => formatBytes(r.bytes, { unit: 'MiB' }),
						},
						{
							key: 'error',
							label: m.backup_col_failure(),
							value: (r) => r.errorCode ?? '—',
						},
					]}
				/>
			</Card>
			<Card title={m.backup_snapshots_title()}>
				<DataTable
					rows={snapshots}
					columns={[
						{
							key: 'resource',
							label: m.backup_col_resource(),
							value: (s) => resourceName(s.resourceId),
						},
						{
							key: 'created',
							label: m.backup_col_created(),
							value: (s) => formatDateTime(s.createdAt),
						},
						{
							key: 'verification',
							label: m.backup_col_verif_level(),
							value: (s) => verificationLabel(s.verification),
						},
						{
							key: 'snapshot',
							label: m.backup_col_snapshot(),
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
				<Card title={m.backup_snapshot_details_title()}>
					<dl className="grid grid-cols-2 gap-4.5 md:gap-5 [&_dt]:mb-1.5 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:wrap-anywhere [&_dd]:text-sm">
						<div>
							<dt>{m.backup_detail_snapshot()}</dt>
							<dd className="break-all">{detailed.resticId}</dd>
						</div>
						<div>
							<dt>{m.backup_detail_source()}</dt>
							<dd>{resourceName(detailed.resourceId)}</dd>
						</div>
						<div>
							<dt>{m.backup_detail_format()}</dt>
							<dd>SysCraft {detailed.format}</dd>
						</div>
						<div>
							<dt>{m.backup_detail_verification()}</dt>
							<dd>{verificationLabel(detailed.verification)}</dd>
						</div>
					</dl>
					<FieldsForm
						fields={[]}
						initial={{}}
						submit={m.backup_verify_files_submit()}
						successMessage={m.backup_verify_files_queued()}
						onSave={async () => {
							unwrap(
								await createBackupRestore({
									data: {
										idempotencyKey: crypto.randomUUID(),
										snapshotId: detailed.id,
										mode: 'files',
										targetName: m.backup_verify_files_target(),
										acknowledgeDataLoss: false,
										acknowledgeDowntime: false,
									},
								}),
							);
							await onRefresh();
						}}
					/>
					<p className="my-2 text-sm">{m.backup_verify_files_note()}</p>
					{detailed.websiteRestoreAvailable && (
						<FieldsForm
							title={m.backup_restore_wp_new_title()}
							description={m.backup_restore_wp_new_desc()}
							fields={[
								{
									name: 'name',
									label: m.backup_field_new_site_name(),
									required: true,
								},
							]}
							initial={{ name: '' }}
							submit={m.backup_restore_wp_new_submit()}
							successMessage={m.backup_restore_wp_new_queued()}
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
							title={m.backup_restore_wp_overwrite_title()}
							description={m.backup_restore_wp_overwrite_desc()}
							fields={[
								{
									name: 'target',
									label: m.backup_field_live_hostname(),
									required: true,
								},
								{
									name: 'confirmation',
									label: m.backup_field_retype_live_hostname(),
									required: true,
								},
								{
									name: 'acknowledge',
									label: m.backup_field_ack_overwrite(),
									options: [
										{
											value: 'confirmed',
											label: m.backup_ack_wp_overwrite(),
										},
									],
									required: true,
								},
							]}
							initial={{ target: '', confirmation: '', acknowledge: '' }}
							submit={m.backup_restore_wp_overwrite_submit()}
							successMessage={m.backup_restore_wp_overwrite_queued()}
							onSave={async ({ target, confirmation, acknowledge }) => {
								if (
									!target ||
									confirmation !== target ||
									acknowledge !== 'confirmed'
								) {
									throw new Error(m.backup_ack_wp_error());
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
							title={m.backup_test_volume_title()}
							description={m.backup_test_volume_desc()}
							fields={[]}
							initial={{}}
							submit={m.backup_test_volume_submit()}
							successMessage={m.backup_test_volume_queued()}
							onSave={async () => {
								unwrap(
									await createBackupRestore({
										data: {
											idempotencyKey: crypto.randomUUID(),
											snapshotId: detailed.id,
											mode: 'test',
											targetName: m.backup_test_volume_target(),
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
							title={m.backup_restore_vol_new_title()}
							fields={[
								{
									name: 'name',
									label: m.backup_field_new_vol_name(),
									required: true,
								},
							]}
							initial={{ name: '' }}
							submit={m.backup_restore_vol_new_submit()}
							successMessage={m.backup_restore_vol_new_queued()}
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
							title={m.backup_restore_vol_overwrite_title()}
							description={m.backup_restore_vol_overwrite_desc()}
							fields={[
								{
									name: 'target',
									label: m.backup_field_existing_vol_name(),
									required: true,
								},
								{
									name: 'confirmation',
									label: m.backup_field_retype_vol_name(),
									required: true,
								},
								{
									name: 'acknowledge',
									label: m.backup_field_ack_overwrite(),
									options: [
										{
											value: 'confirmed',
											label: m.backup_ack_vol_overwrite(),
										},
									],
									required: true,
								},
							]}
							initial={{ target: '', confirmation: '', acknowledge: '' }}
							submit={m.backup_restore_vol_overwrite_submit()}
							successMessage={m.backup_restore_vol_overwrite_queued()}
							onSave={async ({ target, confirmation, acknowledge }) => {
								if (
									!target ||
									confirmation !== target ||
									acknowledge !== 'confirmed'
								) {
									throw new Error(m.backup_ack_target_error());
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
							title={m.backup_restore_db_new_title()}
							description={m.backup_restore_db_new_desc()}
							fields={[
								{
									name: 'instance',
									label: m.backup_field_target_instance(),
									options: restoreTargets.map((target) => ({
										value: target.id,
										label: target.name,
									})),
									required: true,
								},
								{
									name: 'name',
									label: m.backup_field_new_db_name(),
									required: true,
								},
							]}
							initial={{ instance: '', name: '' }}
							submit={m.backup_restore_db_new_submit()}
							successMessage={m.backup_restore_db_new_queued()}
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
							title={m.backup_restore_db_overwrite_title({
								engine: detailed.engine === 'mariadb' ? 'MariaDB' : 'PostgreSQL',
							})}
							description={
								detailed.engine === 'mariadb'
									? m.backup_restore_db_overwrite_desc_mariadb()
									: m.backup_restore_db_overwrite_desc_postgres()
							}
							fields={[
								{
									name: 'instance',
									label: m.backup_field_target_instance(),
									options: restoreTargets.map((target) => ({
										value: target.id,
										label: target.name,
									})),
									required: true,
								},
								{
									name: 'target',
									label: m.backup_field_existing_db_name(),
									required: true,
								},
								{
									name: 'confirmation',
									label: m.backup_field_retype_db_name(),
									required: true,
								},
								{
									name: 'acknowledge',
									label: m.backup_field_ack_overwrite(),
									options: [
										{
											value: 'confirmed',
											label: m.backup_ack_db_overwrite(),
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
							submit={m.backup_restore_db_overwrite_submit()}
							successMessage={m.backup_restore_db_overwrite_queued()}
							onSave={async ({ instance, target, confirmation, acknowledge }) => {
								if (
									!instance ||
									!target ||
									confirmation !== target ||
									acknowledge !== 'confirmed'
								) {
									throw new Error(m.backup_ack_target_error());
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
							{
								key: 'status',
								label: m.backup_col_status(),
								value: (restore) => translateStatus(restore.status),
							},
							{
								key: 'result',
								label: m.backup_detail_verification(),
								value: (restore) =>
									restore.resourceVerified
										? m.backup_verif_resource_ok()
										: restore.filesVerified
											? m.backup_verif_files_ok()
											: '—',
							},
							...(detailed.resourceType === 'volume' ||
							detailed.resourceType === 'database'
								? [
										{
											key: 'rollback',
											label:
												detailed.resourceType === 'volume'
													? m.backup_col_rollback_volume()
													: m.backup_col_rollback_db(),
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
