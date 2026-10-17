import { createFileRoute } from '@tanstack/react-router';
import { ResourceDetail } from '@/features/resources';
export const Route = createFileRoute('/databases/$databaseId/settings')({ component: Page });
function Page() {
	const { databaseId } = Route.useParams();
	return <ResourceDetail kind="databases" id={databaseId} tab="settings" />;
}
