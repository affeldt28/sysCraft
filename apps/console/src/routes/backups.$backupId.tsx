import { createFileRoute } from '@tanstack/react-router';
import { BackupHosting } from '@/features/backup-hosting';
export const Route = createFileRoute('/backups/$backupId')({ component: Page });
function Page() {
	const { backupId } = Route.useParams();
	return <BackupHosting backupId={backupId} />;
}
