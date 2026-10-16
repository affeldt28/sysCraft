import { createFileRoute } from '@tanstack/react-router';
import { ResourceDetail } from '@/features/resources';
export const Route = createFileRoute('/containers/$containerId/settings')({ component: Page });
function Page() {
	const { containerId } = Route.useParams();
	return <ResourceDetail kind="containers" id={containerId} tab="settings" />;
}
