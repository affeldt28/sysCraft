import { createFileRoute } from '@tanstack/react-router';
import { LiveServer } from '@/features/live';
export const Route = createFileRoute('/servers/$serverId/settings')({ component: Page });
function Page() {
	const { serverId } = Route.useParams();
	return <LiveServer id={serverId} tab="settings" />;
}
