import { createFileRoute } from '@tanstack/react-router';
import { MaintenanceConsole } from '@/features/maintenance';

export const Route = createFileRoute('/maintenance/history')({
	component: Page,
});

function Page() {
	return <MaintenanceConsole tab="history" />;
}
