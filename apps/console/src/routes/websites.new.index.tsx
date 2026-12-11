import { createFileRoute, redirect } from '@tanstack/react-router';
import { CreateHostedWebsite } from '@/features/website-hosting';
import { websiteCreationSearch } from '@/lib/website-creation-search';

const legacyPaths = {
	'default-nginx': '/websites/new/nginx',
	wordpress: '/websites/new/wordpress',
	'github-static': '/websites/new/github-static',
	'github-compose': '/websites/new/github-compose',
} as const;

export const Route = createFileRoute('/websites/new/')({
	validateSearch: (
		search: Record<string, unknown>,
	): { projectId?: string; type?: keyof typeof legacyPaths } => ({
		...websiteCreationSearch(search),
		type:
			typeof search.type === 'string' && Object.hasOwn(legacyPaths, search.type)
				? (search.type as keyof typeof legacyPaths)
				: undefined,
	}),
	beforeLoad: ({ search: { type, projectId } }) => {
		if (type) throw redirect({ to: legacyPaths[type], search: projectId ? { projectId } : {} });
	},
	component: WebsitesNewRoute,
});

function WebsitesNewRoute() {
	const { projectId } = Route.useSearch();
	return <CreateHostedWebsite initialProjectId={projectId} />;
}
