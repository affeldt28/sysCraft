import { createFileRoute } from '@tanstack/react-router';
import { RegisterServer } from '@/features/live';
export const Route = createFileRoute('/servers/new')({ component: RegisterServer });
