import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { saveBackupSchedule } from '@/lib/backups.functions';
import { unwrap } from '@/lib/providers';
import type { BackupSourcesData, BackupsData } from './shared';

export function BackupSchedulesSection({
	ready,
	section,
	resourceId,
	repositories,
	policies,
	selected,
	sources,
	resourceName,
	onConfirmRun,
	onRefresh,
}: {
	ready: boolean;
	section?: 'storage' | 'schedules';
	resourceId?: string;
	repositories: BackupsData['repositories'];
	policies: BackupsData['policies'];
	selected: BackupsData['repositories'][number] | undefined;
	sources: BackupSourcesData;
	resourceName: (id: string) => string;
	onConfirmRun: (policy: { id: string; name: string }) => void;
	onRefresh: () => Promise<void>;
}) {
	return (
		<>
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
							onClick: () => onConfirmRun({ id: p.id, name: p.name }),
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
									...sources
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
							await onRefresh();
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
		</>
	);
}
