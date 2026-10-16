import { createFileRoute } from '@tanstack/react-router';
import { ResourceList } from '@/features/resources';
export const Route = createFileRoute('/websites/')({ component: Page });
function Page() {
	return <ResourceList kind="websites" />;
}
