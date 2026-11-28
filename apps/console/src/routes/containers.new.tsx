import { createFileRoute } from '@tanstack/react-router';
import { DeployContainer } from '@/features/docker-management';
export const Route = createFileRoute('/containers/new')({ component: DeployContainer });
