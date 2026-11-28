import { createFileRoute } from '@tanstack/react-router';
import { HostedWebsites } from '@/features/website-hosting';
export const Route = createFileRoute('/websites/')({ component: HostedWebsites });
