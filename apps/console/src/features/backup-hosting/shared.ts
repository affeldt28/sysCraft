import type { getBackupSources, getBackups } from '@/lib/backups.functions';
import * as m from '@/paraglide/messages';

export type BackupsData = NonNullable<Awaited<ReturnType<typeof getBackups>>['data']>;
export type BackupSourcesData = NonNullable<Awaited<ReturnType<typeof getBackupSources>>['data']>;

export function verificationLabel(verification: string): string {
	switch (verification) {
		case 'not_verified':
			return m.backup_verif_not_verified();
		case 'metadata_verified':
			return m.backup_verif_metadata_verified();
		case 'repository_checked':
			return m.backup_verif_repository_checked();
		case 'restore_tested':
			return m.backup_verif_restore_tested();
		case 'verification_failed':
			return m.backup_verif_verification_failed();
		default:
			return verification;
	}
}
