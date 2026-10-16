import { createFileRoute } from '@tanstack/react-router';
import { BackupSchedules } from '@/features/backups';
export const Route = createFileRoute('/backups/schedules')({ component: Page });
function Page() {
	return <BackupSchedules />;
}
