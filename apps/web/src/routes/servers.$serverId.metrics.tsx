import { createFileRoute } from '@tanstack/react-router';
import { ResourceDetail } from '@/features/resources';
export const Route = createFileRoute('/servers/$serverId/metrics')({ component: Page });
function Page() {
	const { serverId } = Route.useParams();
	return <ResourceDetail kind="servers" id={serverId} tab="metrics" />;
}
