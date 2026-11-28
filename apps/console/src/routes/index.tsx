import { createFileRoute } from '@tanstack/react-router';
import { Dashboard } from '@/features/dashboard';
import { LiveDashboard } from '@/features/live';
import { useRuntime } from '@/lib/live-context';
export const Route = createFileRoute('/')({ component: Page });
function Page() {
	const { mode } = useRuntime();
	return mode === 'live' ? <LiveDashboard /> : <Dashboard />;
}
