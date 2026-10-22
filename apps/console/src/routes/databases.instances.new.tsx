import { createFileRoute } from '@tanstack/react-router';
import { DatabaseHosting } from '@/features/database-hosting';
export const Route = createFileRoute('/databases/instances/new')({
	component: () => <DatabaseHosting create="instance" />,
});
