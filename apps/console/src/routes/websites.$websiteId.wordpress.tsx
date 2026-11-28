import { createFileRoute } from '@tanstack/react-router';
import { HostedWebsite } from '@/features/website-hosting';
export const Route = createFileRoute('/websites/$websiteId/wordpress')({ component: Page });
function Page() {
	const { websiteId } = Route.useParams();
	return <HostedWebsite id={websiteId} tab="wordpress" />;
}
