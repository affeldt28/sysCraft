import { createFileRoute } from '@tanstack/react-router';
import { BackupHosting } from '@/features/backup-hosting';
export const Route = createFileRoute('/backups/schedules')({
	component: () => <BackupHosting section="schedules" />,
});
