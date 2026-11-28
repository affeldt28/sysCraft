import { createFileRoute } from '@tanstack/react-router';
import { BackupHosting } from '@/features/backup-hosting';
export const Route = createFileRoute('/databases/$databaseId/backups')({ component: Page });
function Page() {
	const { databaseId } = Route.useParams();
	return <BackupHosting resourceId={databaseId} />;
}
