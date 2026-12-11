import { createFileRoute } from '@tanstack/react-router';
import { WebsiteFilesTab } from '@/features/website-files';

export const Route = createFileRoute('/websites/$websiteId/files')({
	component: Page,
});

function Page() {
	const { websiteId } = Route.useParams();
	return <WebsiteFilesTab id={websiteId} />;
}
