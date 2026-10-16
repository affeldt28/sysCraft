import { createFileRoute } from '@tanstack/react-router';
import { NotificationsPage } from '@/features/security';
export const Route = createFileRoute('/notifications')({ component: Page });
function Page() {
	return <NotificationsPage />;
}
