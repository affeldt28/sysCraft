import { createFileRoute } from '@tanstack/react-router';
import { ManagedContainerList } from '@/features/docker-management';
export const Route = createFileRoute('/containers/')({ component: ManagedContainerList });
