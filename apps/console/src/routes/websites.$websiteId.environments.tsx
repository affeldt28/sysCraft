import { createFileRoute } from '@tanstack/react-router';
import { WebsiteEnvironmentsTab } from '@/features/website-environments';

export const Route = createFileRoute('/websites/$websiteId/environments')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <WebsiteEnvironmentsTab id={websiteId} />;
}
