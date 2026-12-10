import { createFileRoute } from '@tanstack/react-router';
import { WebsiteClonePage } from '@/features/website-cloning';

export const Route = createFileRoute('/websites/$websiteId/clone')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <WebsiteClonePage websiteId={websiteId} />;
}
