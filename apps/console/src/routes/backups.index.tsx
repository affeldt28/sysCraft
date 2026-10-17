import { createFileRoute } from '@tanstack/react-router';
import { BackupsView } from '@/features/backups';
export const Route = createFileRoute('/backups/')({ component: Page });
function Page() {
	return <BackupsView />;
}
