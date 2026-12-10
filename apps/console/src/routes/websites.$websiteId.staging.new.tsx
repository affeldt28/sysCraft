import { createFileRoute } from '@tanstack/react-router';
import { CreateStagingEnvironmentPage } from '@/features/website-staging';

export const Route = createFileRoute('/websites/$websiteId/staging/new')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <CreateStagingEnvironmentPage websiteId={websiteId} />;
}
