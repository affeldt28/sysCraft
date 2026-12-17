import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Card, ConfirmPhrasePanel, PageHeader, Tabs } from '@/components/shared/ui';
import {
	createBackup,
	exportBackupRecovery,
	getBackupSources,
	getBackups,
} from '@/lib/backups.functions';
import { getInfrastructure } from '@/lib/infrastructure.functions';
import { keys, unwrap } from '@/lib/providers';
import { BackupHistoryAndRestoreSection } from './backup-hosting/restore-section';
import { BackupSchedulesSection } from './backup-hosting/schedule-section';
import { BackupStorageSection } from './backup-hosting/storage-section';

const key = keys.backups;

export function BackupHosting({
	resourceId,
	section,
	backupId,
}: {
	resourceId?: string;
	section?: 'storage' | 'schedules';
	backupId?: string;
}) {
	const client = useQueryClient(),
		query = useQuery({
			queryKey: key,
			queryFn: async () => unwrap(await getBackups()),
			refetchInterval: 5000,
		});
	const sources = useQuery({
		queryKey: keys.backupSources,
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
			<BackupStorageSection
				ready={ready}
				section={section}
				data={data}
				repositories={repositories}
				policies={policies}
				selected={selected}
				servers={infrastructure.data?.servers ?? []}
				onSelectRepository={setRepositoryId}
				onAction={action}
				onConfirmRecovery={(repository) => setConfirm({ kind: 'recovery', ...repository })}
				onRefresh={refresh}
			/>
			<BackupSchedulesSection
				ready={ready}
				section={section}
				resourceId={resourceId}
				repositories={repositories}
				policies={policies}
				selected={selected}
				sources={sources.data ?? []}
				resourceName={resourceName}
				onConfirmRun={(policy) => setConfirm({ kind: 'run', ...policy })}
				onRefresh={refresh}
			/>
			<BackupHistoryAndRestoreSection
				data={data}
				runs={runs}
				snapshots={snapshots}
				detailed={detailed}
				detailedRepository={detailedRepository}
				restoreTargets={restoreTargets}
				resourceName={resourceName}
				onRefresh={refresh}
			/>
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
					<ConfirmPhrasePanel
						phrase={confirm.name}
						mismatchMessage="Name does not match"
						confirmLabel={
							confirm.kind === 'run' ? 'Start backup' : 'Download recovery material'
						}
						cancelLabel="Cancel"
						onCancel={() => setConfirm(null)}
						onConfirm={async (typedName) => {
							if (confirm.kind === 'run') {
								unwrap(
									await createBackup({
										data: {
											idempotencyKey: crypto.randomUUID(),
											policyId: confirm.id,
											acknowledgeDowntime: true,
										},
									}),
								);
							} else {
								const recovery = unwrap(
									await exportBackupRecovery({
										data: {
											repositoryId: confirm.id,
											confirmName: typedName,
										},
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
				</Card>
			)}
		</>
	);
}
