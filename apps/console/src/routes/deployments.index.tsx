import { createFileRoute } from '@tanstack/react-router';
import { GitDeploymentsConsole } from '@/features/git-deployments';

export const Route = createFileRoute('/deployments/')({
	validateSearch: (search: Record<string, unknown>): { projectId?: string } =>
		typeof search.projectId === 'string' && search.projectId
			? { projectId: search.projectId }
			: {},
	component: Page,
});

function Page() {
	const search = Route.useSearch();
	return <GitDeploymentsConsole initialProjectId={search.projectId} />;
}
