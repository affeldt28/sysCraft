import { createFileRoute } from '@tanstack/react-router';
import { DatabaseHosting } from '@/features/database-hosting';
export const Route = createFileRoute('/databases/$databaseId/')({ component: Page });
function Page() {
	const { databaseId } = Route.useParams();
	return <DatabaseHosting databaseId={databaseId} tab="overview" />;
}
