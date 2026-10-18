import { createFileRoute } from '@tanstack/react-router';
import { ResourceDetail } from '@/features/resources';
export const Route = createFileRoute('/websites/$websiteId/wordpress')({ component: Page });
function Page() {
	const { websiteId } = Route.useParams();
	return <ResourceDetail kind="websites" id={websiteId} tab="wordpress" />;
}
