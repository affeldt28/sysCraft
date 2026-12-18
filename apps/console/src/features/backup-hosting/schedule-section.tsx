import { Card, DataTable, FieldsForm } from '@/components/shared/ui';
import { saveBackupSchedule } from '@/lib/backups.functions';
import { formatDateTime } from '@/lib/format';
import { unwrap } from '@/lib/providers';
import * as m from '@/paraglide/messages';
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
	const retentionLabels: Record<string, () => string> = {
		last: () => m.backup_keep_last(),
		hourly: () => m.backup_keep_hourly(),
		daily: () => m.backup_keep_daily(),
		weekly: () => m.backup_keep_weekly(),
		monthly: () => m.backup_keep_monthly(),
		yearly: () => m.backup_keep_yearly(),
	};
	return (
		<>
			<Card title={m.backup_policies_title()}>
				<DataTable
					rows={policies}
					columns={[
						{ key: 'name', label: m.backup_col_policy(), value: (p) => p.name },
						{
							key: 'resource',
							label: m.backup_col_resource(),
							value: (p) => resourceName(p.resourceId),
						},
						{
							key: 'schedule',
							label: m.backup_col_schedule(),
							value: (p) => `${p.cron} · ${p.timezone}`,
						},
						{
							key: 'state',
							label: m.backup_col_auto(),
							value: (p) => (p.enabled ? m.status_enabled() : m.status_disabled()),
						},
						{
							key: 'next',
							label: m.backup_col_next_run(),
							value: (p) =>
								p.enabled ? formatDateTime(p.nextRunAt) : m.backup_manual_only(),
						},
					]}
					actions={(p) => [
						{
							label: m.backup_back_up_now(),
							onClick: () => onConfirmRun({ id: p.id, name: p.name }),
						},
					]}
				/>
			</Card>
			{ready && (section === 'schedules' || resourceId) && (
				<Card title={m.backup_policy_config_title()}>
					<FieldsForm
						fields={(v) => [
							{ name: 'name', label: m.backup_field_policy_name(), required: true },
							{
								name: 'repositoryId',
								label: m.backup_field_repository(),
								required: true,
								options: [
									{ value: '', label: m.backup_choose_repository() },
									...repositories.map((r) => ({
										value: r.id,
										label: `${r.name} · ${r.serverName}`,
									})),
								],
							},
							{
								name: 'resource',
								label: m.backup_field_source_resource(),
								required: true,
								options: [
									{ value: '', label: m.backup_choose_source_resource() },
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
							{ name: 'cron', label: m.backup_field_cron(), required: true },
							{ name: 'timezone', label: m.backup_field_timezone(), required: true },
							{
								name: 'consistency',
								label: m.backup_field_consistency(),
								options: [
									{
										value: 'offline',
										label: m.backup_consistency_offline(),
									},
									{
										value: 'best_effort',
										label: m.backup_consistency_best_effort(),
									},
								],
							},
							{
								name: 'enabled',
								label: m.backup_field_enabled(),
								options: [
									{ value: 'false', label: m.backup_auto_disabled() },
									{ value: 'true', label: m.status_enabled() },
								],
							},
							{
								name: 'temporaryMiB',
								label: m.backup_field_temp_limit(),
								type: 'number',
								min: 1,
								required: true,
							},
							{
								name: 'timeout',
								label: m.backup_field_timeout(),
								type: 'number',
								min: 60,
								max: 480,
								required: true,
							},
							{
								name: 'uploadKiB',
								label: m.backup_field_upload_limit(),
								type: 'number',
								min: 0,
								required: true,
							},
							...['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'].map(
								(name) => ({
									name,
									label: retentionLabels[name]!(),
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
						submit={m.backup_policy_submit()}
						successMessage={m.backup_policy_saved()}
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
					<p className="text-sm mt-3">{m.backup_policy_note()}</p>
				</Card>
			)}
		</>
	);
}
