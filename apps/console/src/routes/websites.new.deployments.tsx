import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { GitDeploymentsConsole } from '@/features/git-deployments';

export const Route = createFileRoute('/websites/new/deployments')({
	validateSearch: (search: Record<string, unknown>): { projectId?: string } =>
		typeof search.projectId === 'string' && search.projectId
			? { projectId: search.projectId }
			: {},
	component: Page,
});

function Page() {
	const search = Route.useSearch();
	const navigate = useNavigate();
	return (
		<GitDeploymentsConsole
			initialProjectId={search.projectId}
			onBack={() =>
				void navigate({
					to: '/websites/new',
					search: search.projectId ? { projectId: search.projectId } : {},
				})
			}
		/>
	);
}
