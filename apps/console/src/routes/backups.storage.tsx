import { createFileRoute } from '@tanstack/react-router';
import { BackupStorage } from '@/features/backups';
export const Route = createFileRoute('/backups/storage')({ component: Page });
function Page() {
	return <BackupStorage />;
}
