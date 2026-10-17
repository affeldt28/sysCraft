import { createFileRoute } from '@tanstack/react-router';
import { ResourceCreate } from '@/features/resources';
export const Route = createFileRoute('/containers/new')({ component: Page });
function Page() {
	return <ResourceCreate kind="containers" />;
}
