import { createFileRoute } from '@tanstack/react-router';
import { CreateHostedWebsite } from '@/features/website-hosting';
import { websiteCreationSearch } from '@/lib/website-creation-search';

export const Route = createFileRoute('/websites/new/github-compose')({
	validateSearch: websiteCreationSearch,
	component: Page,
});

function Page() {
	const { projectId } = Route.useSearch();
	return <CreateHostedWebsite initialType="github-compose" initialProjectId={projectId} />;
}
