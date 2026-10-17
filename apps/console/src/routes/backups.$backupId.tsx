import { createFileRoute } from '@tanstack/react-router';
import { BackupDetail } from '@/features/backups';
export const Route = createFileRoute('/backups/$backupId')({ component: Page });
function Page() {
	const { backupId } = Route.useParams();
	return <BackupDetail id={backupId} />;
}
