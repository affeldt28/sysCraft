import { createFileRoute } from '@tanstack/react-router';
import { StagingEnvironmentsPanel } from '@/features/website-staging';

export const Route = createFileRoute('/websites/$websiteId/staging/')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <StagingEnvironmentsPanel websiteId={websiteId} />;
}
