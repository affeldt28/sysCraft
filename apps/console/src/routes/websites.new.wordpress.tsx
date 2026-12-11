import { createFileRoute } from '@tanstack/react-router';
import { CreateHostedWebsite } from '@/features/website-hosting';
import { websiteCreationSearch } from '@/lib/website-creation-search';

export const Route = createFileRoute('/websites/new/wordpress')({
	validateSearch: websiteCreationSearch,
	component: Page,
});

function Page() {
	const { projectId } = Route.useSearch();
	return <CreateHostedWebsite initialType="wordpress" initialProjectId={projectId} />;
}
