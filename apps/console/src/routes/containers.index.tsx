import { createFileRoute } from '@tanstack/react-router';
import { ResourceList } from '@/features/resources';
export const Route = createFileRoute('/containers/')({ component: Page });
function Page() {
	return <ResourceList kind="containers" />;
}
