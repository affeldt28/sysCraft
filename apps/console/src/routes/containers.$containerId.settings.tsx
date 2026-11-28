import { createFileRoute } from '@tanstack/react-router';
import { LiveContainerPage } from '@/features/live';
export const Route = createFileRoute('/containers/$containerId/settings')({ component: Page });
function Page() {
	const { containerId } = Route.useParams();
	return <LiveContainerPage encoded={containerId} tab="settings" />;
}
