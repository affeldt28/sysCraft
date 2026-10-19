import { createFileRoute } from '@tanstack/react-router';
import { Proxies } from '@/features/proxy';
export const Route = createFileRoute('/proxy/$serverId')({ component: Page });
function Page() {
	const { serverId } = Route.useParams();
	return <Proxies serverId={serverId} />;
}
