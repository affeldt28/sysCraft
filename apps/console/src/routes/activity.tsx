import { createFileRoute } from '@tanstack/react-router';
import { ActivityPage } from '@/features/security';
export const Route = createFileRoute('/activity')({ component: Page });
function Page() {
	return <ActivityPage />;
}
