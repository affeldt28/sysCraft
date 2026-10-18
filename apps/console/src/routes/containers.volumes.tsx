import { createFileRoute } from '@tanstack/react-router';
import { DockerInventory } from '@/features/docker-management';
export const Route = createFileRoute('/containers/volumes')({
	component: () => <DockerInventory kind="volumes" />,
});
