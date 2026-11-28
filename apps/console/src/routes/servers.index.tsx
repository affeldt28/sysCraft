import { createFileRoute } from '@tanstack/react-router';
import { LiveServers } from '@/features/live';
export const Route = createFileRoute('/servers/')({ component: LiveServers });
