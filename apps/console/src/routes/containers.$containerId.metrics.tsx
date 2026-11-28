import { createFileRoute } from '@tanstack/react-router';
import { LiveContainerPage } from '@/features/live';
export const Route = createFileRoute('/containers/$containerId/metrics')({ component: Page });
function Page() {
	const { containerId } = Route.useParams();
	return <LiveContainerPage encoded={containerId} tab="metrics" />;
}
