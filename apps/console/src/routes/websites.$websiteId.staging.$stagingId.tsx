import { createFileRoute } from '@tanstack/react-router';
import { StagingEnvironmentDetailPage } from '@/features/website-staging';

export const Route = createFileRoute('/websites/$websiteId/staging/$stagingId')({
	component: Page,
});

function Page() {
	const { websiteId, stagingId } = Route.useParams();
	return <StagingEnvironmentDetailPage websiteId={websiteId} stagingId={stagingId} />;
}
