import { createFileRoute } from '@tanstack/react-router';
import { ProjectsList } from '@/features/projects';

export const Route = createFileRoute('/projects/')({
	component: ProjectsList,
});
