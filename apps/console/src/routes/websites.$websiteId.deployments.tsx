import { createFileRoute } from '@tanstack/react-router';
import { WebsiteDeploymentsTab } from '@/features/git-deployments';

export const Route = createFileRoute('/websites/$websiteId/deployments')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <WebsiteDeploymentsTab id={websiteId} />;
}
