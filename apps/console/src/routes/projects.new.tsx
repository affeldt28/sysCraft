import { createFileRoute } from '@tanstack/react-router';
import { CreateProjectPage } from '@/features/projects';

export const Route = createFileRoute('/projects/new')({
	component: CreateProjectPage,
});
