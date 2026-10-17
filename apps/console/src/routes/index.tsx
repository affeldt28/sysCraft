import { createFileRoute } from '@tanstack/react-router';
import { Dashboard } from '@/features/dashboard';
export const Route = createFileRoute('/')({ component: Page });
function Page() {
	return <Dashboard />;
}
