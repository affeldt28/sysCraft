import { createFileRoute } from '@tanstack/react-router';
import { ResourceCreate } from '@/features/resources';
export const Route = createFileRoute('/servers/new')({ component: Page });
function Page() {
	return <ResourceCreate kind="servers" />;
}
