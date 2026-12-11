import { createFileRoute } from '@tanstack/react-router';
import { CreateHostedWebsite } from '@/features/website-hosting';

type WebsiteNewSearch = {
	projectId?: string;
	type?: 'default-nginx' | 'wordpress' | 'github-static' | 'github-compose';
};

const allowedTypes = new Set(['default-nginx', 'wordpress', 'github-static', 'github-compose']);

export const Route = createFileRoute('/websites/new/')({
	validateSearch: (search: Record<string, unknown>): WebsiteNewSearch => {
		const rawType = typeof search.type === 'string' ? search.type : undefined;
		const rawProject = typeof search.projectId === 'string' ? search.projectId : undefined;
		return {
			...(rawProject ? { projectId: rawProject } : {}),
			...(rawType && allowedTypes.has(rawType)
				? { type: rawType as WebsiteNewSearch['type'] }
				: {}),
		};
	},
	component: WebsitesNewRoute,
});

function WebsitesNewRoute() {
	const search = Route.useSearch();
	return <CreateHostedWebsite initialType={search.type} initialProjectId={search.projectId} />;
}
