import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { Button } from '@/components/ui/button';
import { addBackupRepository, mutateBackupRepository } from '@/lib/backups.functions';
import { unwrap } from '@/lib/providers';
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
									onConfirmRecovery({ id: selected.id, name: selected.name })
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
							onSettled={onRefresh}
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
							await onRefresh();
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
												await onRefresh();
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
							await onRefresh();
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
									...servers.map((r) => ({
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
							await onRefresh();
						}}
					/>
					<p className="text-sm mt-3">
						Local paths are managed by the agent. Repository passwords are generated
						automatically. Export recovery material and keep it separately from
						SysCraft.
					</p>
				</Card>
			)}
		</>
	);
}
