import { createFileRoute } from '@tanstack/react-router';
import { GitDeploymentsConsole } from '@/features/git-deployments';

export const Route = createFileRoute('/deployments/')({
	component: Page,
});

function Page() {
	return <GitDeploymentsConsole />;
}
