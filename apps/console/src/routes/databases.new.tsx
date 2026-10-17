import { createFileRoute } from '@tanstack/react-router';
import { ResourceCreate } from '@/features/resources';
export const Route = createFileRoute('/databases/new')({ component: Page });
function Page() {
	return <ResourceCreate kind="databases" />;
}
