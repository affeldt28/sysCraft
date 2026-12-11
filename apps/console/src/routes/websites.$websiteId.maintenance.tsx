import { createFileRoute } from '@tanstack/react-router';
import { WebsiteMaintenanceTab } from '@/features/maintenance';

export const Route = createFileRoute('/websites/$websiteId/maintenance')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <WebsiteMaintenanceTab id={websiteId} />;
}
