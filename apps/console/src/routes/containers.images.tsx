import { createFileRoute } from '@tanstack/react-router';
import { DockerInventory } from '@/features/docker-management';
export const Route = createFileRoute('/containers/images')({
	component: () => <DockerInventory kind="images" />,
});
