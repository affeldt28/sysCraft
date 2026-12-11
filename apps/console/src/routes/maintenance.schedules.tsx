import { createFileRoute } from '@tanstack/react-router';
import { MaintenanceConsole } from '@/features/maintenance';

export const Route = createFileRoute('/maintenance/schedules')({
	component: Page,
});

function Page() {
	return <MaintenanceConsole tab="schedules" />;
}
