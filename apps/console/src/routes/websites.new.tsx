import { createFileRoute } from '@tanstack/react-router';
import { CreateHostedWebsite } from '@/features/website-hosting';
export const Route = createFileRoute('/websites/new')({ component: CreateHostedWebsite });
