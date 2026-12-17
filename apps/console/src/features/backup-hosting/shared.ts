import type { getBackupSources, getBackups } from '@/lib/backups.functions';

export type BackupsData = NonNullable<Awaited<ReturnType<typeof getBackups>>['data']>;
export type BackupSourcesData = NonNullable<Awaited<ReturnType<typeof getBackupSources>>['data']>;

export const verificationNames: Record<string, string> = {
	not_verified: 'Not verified',
	metadata_verified: 'Snapshot metadata verified',
	repository_checked: 'Repository checked',
	restore_tested: 'Restore tested',
	verification_failed: 'Verification failed',
};
