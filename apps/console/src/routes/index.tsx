import { createFileRoute } from '@tanstack/react-router';
import { LiveDashboard } from '@/features/live';
export const Route = createFileRoute('/')({ component: LiveDashboard });
