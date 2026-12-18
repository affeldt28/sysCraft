import { Card, DataTable, FieldsForm, translateStatus } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { addBackupRepository, mutateBackupRepository } from '@/lib/backups.functions';
import { formatDateTime } from '@/lib/format';
import { unwrap } from '@/lib/providers';
import * as m from '@/paraglide/messages';
import { OperationPanel } from '../docker-management';
import type { BackupsData } from './shared';

export function BackupStorageSection({
	ready,
	section,
	data,
	repositories,
	policies,
	selected,
	servers,
	onSelectRepository,
	onAction,
	onConfirmRecovery,
	onRefresh,
}: {
	ready: boolean;
	section?: 'storage' | 'schedules';
	data: BackupsData | undefined;
	repositories: BackupsData['repositories'];
	policies: BackupsData['policies'];
	selected: BackupsData['repositories'][number] | undefined;
	servers: Array<{ server: { id: string; name: string } }>;
	onSelectRepository: (id: string) => void;
	onAction: (work: () => Promise<unknown>) => Promise<void>;
	onConfirmRecovery: (repository: { id: string; name: string }) => void;
	onRefresh: () => Promise<void>;
}) {
	return (
		<>
			{section !== 'schedules' && (
				<Card title={m.backup_repos_title()}>
					<DataTable
						rows={repositories}
						columns={[
							{ key: 'name', label: m.backup_col_repository(), value: (r) => r.name },
							{
								key: 'server',
								label: m.backup_col_server(),
								value: (r) => r.serverName,
							},
							{
								key: 'storage',
								label: m.backup_col_storage(),
								value: (r) =>
									r.destination.type === 'local'
										? m.backup_storage_local()
										: m.backup_storage_s3(),
							},
							{
								key: 'health',
								label: m.backup_col_health(),
								value: (r) => translateStatus(r.health),
							},
							{
								key: 'check',
								label: m.backup_col_last_check(),
								value: (r) =>
									r.lastCheckedAt
										? formatDateTime(r.lastCheckedAt)
										: m.common_never(),
							},
						]}
					/>
					<div className="flex flex-wrap gap-2 mt-4">
						{repositories.map((r) => (
							<Button
								key={r.id}
								variant={selected?.id === r.id ? 'default' : 'outline'}
								onClick={() => onSelectRepository(r.id)}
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
											void onAction(async () =>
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
												inspect: m.backup_repo_cmd_inspect(),
												check: m.backup_repo_cmd_check(),
												check_data: m.backup_repo_cmd_check_data(),
												stats: m.backup_repo_cmd_stats(),
											}[command]
										}
									</Button>
								),
							)}
							<Button
								variant="outline"
								onClick={() =>
									onConfirmRecovery({ id: selected.id, name: selected.name })
								}
							>
								{m.backup_repo_export_recovery()}
							</Button>
						</div>
					)}
					{selected && (
						<OperationPanel
							serverId={selected.serverId}
							resourceId={selected.id}
							onSettled={onRefresh}
						/>
					)}
				</Card>
			)}
			{section === 'storage' && selected && (
				<Card title={m.backup_maintenance_title()}>
					<FieldsForm
						key={selected.id}
						fields={[
							{
								name: 'policy',
								label: m.backup_field_retention_policy(),
								required: true,
								options: policies
									.filter((policy) => policy.repositoryId === selected.id)
									.map((policy) => ({ value: policy.id, label: policy.name })),
							},
						]}
						initial={{ policy: '' }}
						submit={m.backup_preview_retention()}
						successMessage={m.backup_preview_retention_queued()}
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
							await onRefresh();
						}}
					/>
					{(data?.reviews ?? [])
						.filter((review) => review.repositoryId === selected.id)
						.map((review) => (
							<div key={review.id} className="my-3 border-t pt-3">
								<p>
									{m.backup_snapshots_eligible({
										policy:
											policies.find((policy) => policy.id === review.policyId)
												?.name ?? '',
										count: String(review.snapshotIds.length),
									})}
								</p>
								{review.appliedAt ? (
									<p>{m.backup_review_applied()}</p>
								) : new Date(review.expiresAt).getTime() <= Date.now() ? (
									<p>{m.backup_review_expired()}</p>
								) : (
									review.snapshotIds.length > 0 && (
										<FieldsForm
											fields={[
												{
													name: 'confirmName',
													label: m.backup_type_to_confirm({
														name: selected.name,
													}),
													required: true,
												},
											]}
											initial={{ confirmName: '' }}
											submit={m.backup_forget_snapshots()}
											successMessage={m.backup_forget_queued()}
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
												await onRefresh();
											}}
										>
											<details>
												<summary>{m.backup_review_snapshot_ids()}</summary>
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
								label: m.backup_type_to_prune({ name: selected.name }),
								required: true,
							},
						]}
						initial={{ confirmName: '' }}
						submit={m.backup_prune_submit()}
						successMessage={m.backup_prune_queued()}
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
							await onRefresh();
						}}
					>
						<p>{m.backup_prune_note()}</p>
					</FieldsForm>
				</Card>
			)}
			{ready && section === 'storage' && (
				<Card title={m.backup_add_repo_title()}>
					<FieldsForm
						fields={(v) => [
							{ name: 'name', label: m.backup_field_repo_name(), required: true },
							{
								name: 'serverId',
								label: m.backup_col_server(),
								required: true,
								options: [
									{ value: '', label: m.backup_choose_server() },
									...servers.map((r) => ({
										value: r.server.id,
										label: r.server.name,
									})),
								],
							},
							{
								name: 'type',
								label: m.backup_field_storage_type(),
								options: [
									{ value: 'local', label: m.backup_storage_local() },
									{ value: 's3', label: m.backup_storage_opt_s3() },
								],
							},
							...(v.type === 's3'
								? [
										{
											name: 'endpoint',
											label: m.backup_field_endpoint(),
											required: true,
											placeholder: 'https://s3.example.com',
										},
										{
											name: 'bucket',
											label: m.backup_field_bucket(),
											required: true,
										},
										{
											name: 'region',
											label: m.backup_field_region(),
											required: true,
										},
										{
											name: 'accessKey',
											label: m.backup_field_access_key(),
											type: 'password',
											required: true,
										},
										{
											name: 'secretKey',
											label: m.backup_field_secret_key(),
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
						submit={m.backup_add_repo_submit()}
						successMessage={m.backup_add_repo_queued()}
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
							await onRefresh();
						}}
					/>
					<p className="text-sm mt-3">{m.backup_add_repo_note()}</p>
				</Card>
			)}
		</>
	);
}
